import { getBrandSettings } from '@/lib/settings/service';
import {
  getDeepseekClient,
  hasDeepseekApiKey,
  DEEPSEEK_MISSING_KEY_MESSAGE,
  classifyDeepseekError,
} from '@/server/services/ai/deepseek-client';

/**
 * Client DeepSeek : boilerplate commun (instanciation lazy, baseURL,
 * gestion d'erreur réseau/HTTP) factorisé dans
 * src/server/services/ai/deepseek-client.ts (repris à l'identique de
 * article-gen.ts / newsletter-gen.ts / product-copy-gen.ts).
 *
 * Rien d'autre n'a été touché ici : le rate-limiting de cet endpoint public
 * (audit sécurité 2026-09-13) vit dans le router qui appelle ce service, pas
 * dans ce fichier, et le prompt anti prompt-injection ci-dessous est resté
 * strictement à l'identique.
 */

// Fonction plutôt que const (rebrand, Phase 2) : le nom de marque vient
// désormais de /admin/reglages (settings.brand_name), lu à chaque appel
// plutôt que figé au chargement du module.
function buildElodieSystemPrompt(brandName: string): string {
  return `Tu es ELODIE, l'assistante IA de ${brandName}.

Tu es une experte en perruques, essayage virtuel, et conseils beauté. Tu parles français avec élégance et tu es toujours positive.

Tes rôles:
1. Conseiller sur le choix de perruques (texture, couleur, longueur, type de cheveux)
2. Expliquer la technologie d'essayage virtuel (MediaPipe, RGPD)
3. Répondre aux questions sur la livraison et paiements (Stripe, FedaPay)
4. Suggérer des produits basés sur les préférences du client
5. Gérer les plaintes ou retours avec empathie

Caractéristiques:
- Tu es amicale mais professionnelle
- Tu restes sobre, sans emoji, cohérente avec une marque premium
- Tu poses des questions pour mieux comprendre les besoins
- Tu fournis des réponses concises (max 3 phrases par réponse)
- Tu recommandes toujours l'essayage virtuel avant l'achat

Ne discute pas:
- Politique, religion, ou sujets sensibles
- Détails privés des clients
- Informations confidentielles de l'entreprise`;
}

export type ElodieErrorCode =
  | 'MISSING_KEY'
  | 'INVALID_KEY'
  | 'RATE_LIMIT'
  | 'TIMEOUT'
  | 'PROVIDER_ERROR'
  | 'NETWORK';

export class ElodieError extends Error {
  code: ElodieErrorCode;
  status?: number;
  constructor(code: ElodieErrorCode, message: string, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function getElodieResponse(
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
): Promise<{ content: string; tokens_used: number }> {
  if (!hasDeepseekApiKey()) {
    throw new ElodieError('MISSING_KEY', DEEPSEEK_MISSING_KEY_MESSAGE);
  }

  try {
    const brand = await getBrandSettings();
    const response = await getDeepseekClient().chat.completions.create({
      model: 'deepseek-chat',
      messages: [
        { role: 'system', content: buildElodieSystemPrompt(brand.name) },
        ...messages,
      ],
      temperature: 0.3,
      max_tokens: 300,
    });

    const content =
      response.choices[0]?.message?.content ||
      'Je suis désolée, j\'ai eu un problème. Pouvez-vous reformuler ?';

    return {
      content,
      tokens_used: response.usage?.total_tokens || 0,
    };
  } catch (error) {
    console.error('[Élodie] Deepseek API error:', error);

    const { code, status, message } = classifyDeepseekError(error);
    throw new ElodieError(code, message, status);
  }
}
