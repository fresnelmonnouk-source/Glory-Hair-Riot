import OpenAI from 'openai';

/**
 * Client DeepSeek partagé (SDK OpenAI pointé sur l'API DeepSeek) + helpers
 * communs aux 4 services IA du projet : product-copy-gen, article-gen,
 * newsletter-gen, elodie.service. Avant cette factorisation, chacun
 * dupliquait à l'identique l'instanciation du client, la vérification de
 * la clé API, la classification des erreurs réseau/HTTP et l'extraction du
 * JSON — voir git history de ces 4 fichiers pour le code d'origine.
 *
 * Ce module ne contient QUE du boilerplate technique : aucun prompt, aucun
 * schéma de sortie, aucun post-traitement métier (anti-tiret, anti-
 * hallucination, garde-fou anti-cliché image...) n'a été touché ni déplacé
 * ici — ça reste dans chaque service, propre à son cas d'usage.
 */

// ─── Client (lazy singleton) ───────────────────────────────────────────
//
// Lazy : on n'instancie PAS au chargement du module, sinon le SDK OpenAI
// throw "OPENAI_API_KEY missing" au build Vercel quand DEEPSEEK_API_KEY
// n'est pas définie (fallback automatique du SDK vers OPENAI_API_KEY).
//
// Un seul singleton partagé par tout le process (au lieu d'un singleton
// par fichier comme avant) : la config (clé + baseURL) est strictement
// identique dans les 4 services, donc regrouper l'instance ne change rien
// d'observable, juste une instanciation en moins.
let _deepseek: OpenAI | null = null;
export function getDeepseekClient(): OpenAI {
  if (!_deepseek) {
    _deepseek = new OpenAI({
      apiKey: process.env.DEEPSEEK_API_KEY ?? 'missing-key',
      baseURL: 'https://api.deepseek.com',
    });
  }
  return _deepseek;
}

// ─── Clé API ────────────────────────────────────────────────────────────
//
// Note : les 4 services lisent process.env.DEEPSEEK_API_KEY directement
// (pas via src/lib/settings/service.ts comme Stripe/FedaPay, qui eux
// permettent une clé configurable en admin avec repli sur l'env var).
// C'est cohérent entre les 4 fichiers concernés ici, donc rien à trancher
// pour cette tâche — signalé pour information seulement.

export function hasDeepseekApiKey(): boolean {
  return Boolean(process.env.DEEPSEEK_API_KEY);
}

/** Message d'erreur repris à l'identique dans les 4 services d'origine. */
export const DEEPSEEK_MISSING_KEY_MESSAGE = 'DEEPSEEK_API_KEY non configurée côté serveur.';

// ─── Classification des erreurs réseau/HTTP ───────────────────────────
//
// Logique reprise à l'identique de product-copy-gen.ts / article-gen.ts /
// elodie.service.ts (les trois partageaient exactement ce même bloc
// if/else). newsletter-gen.ts N'UTILISE PAS cette classification fine :
// il logue l'erreur brute et renvoie toujours PROVIDER_ERROR, sans
// distinguer clé invalide / rate limit / timeout / réseau. C'est une
// incohérence préexistante entre les 4 fichiers, non corrigée ici
// (comportement newsletter-gen volontairement laissé tel quel — à trancher
// par Kody si une harmonisation est souhaitée).

export type DeepseekErrorCode = 'INVALID_KEY' | 'RATE_LIMIT' | 'TIMEOUT' | 'NETWORK' | 'PROVIDER_ERROR';

export interface DeepseekErrorClassification {
  code: DeepseekErrorCode;
  status?: number;
  message: string;
}

export function classifyDeepseekError(error: unknown): DeepseekErrorClassification {
  // SDK OpenAI expose `status` et `code` sur les erreurs API.
  const e = error as { status?: number; code?: string; message?: string };
  const status = e?.status;
  const msg = e?.message ?? String(error);

  if (status === 401 || status === 403) {
    return { code: 'INVALID_KEY', status, message: `Clé DeepSeek invalide ou révoquée (HTTP ${status}).` };
  }
  if (status === 429) {
    return { code: 'RATE_LIMIT', status, message: 'Limite de requêtes DeepSeek atteinte. Réessayez dans une minute.' };
  }
  if (e?.code === 'ETIMEDOUT' || /timeout/i.test(msg)) {
    return { code: 'TIMEOUT', status, message: 'DeepSeek a mis trop de temps à répondre.' };
  }
  if (e?.code === 'ENOTFOUND' || e?.code === 'ECONNREFUSED' || /fetch failed/i.test(msg)) {
    return { code: 'NETWORK', status, message: "Impossible de joindre l'API DeepSeek." };
  }
  return { code: 'PROVIDER_ERROR', status, message: `DeepSeek a renvoyé une erreur : ${msg.slice(0, 200)}` };
}

// ─── Extraction JSON défensive ─────────────────────────────────────────
//
// Extrait la sous-chaîne { ... } entre la première accolade ouvrante et la
// dernière accolade fermante — tolère un éventuel texte parasite autour du
// JSON, mais ne protège PAS contre une troncature en plein milieu de
// l'objet (d'où le max_tokens généreux dans chaque appelant, cf. mémoire
// "troncature max_tokens"). Retourne `null` si aucune paire d'accolades
// cohérente n'est trouvée.
//
// Repris à l'identique (indexOf/lastIndexOf) de product-copy-gen.ts et
// article-gen.ts. Équivalent strict de la regex /\{[\s\S]*\}/ utilisée
// dans newsletter-gen.ts (un `[\s\S]*` glouton s'arrête forcément à la
// DERNIÈRE occurrence de '}' dans la chaîne, donc même résultat) : les
// trois services partagent maintenant cette même fonction.
export function extractJsonBraces(raw: string): string | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  return raw.slice(start, end + 1);
}
