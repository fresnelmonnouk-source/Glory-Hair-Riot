/**
 * Verrou de régression textuel sur les migrations SQL 018-022 (audit
 * sécurité 2026-09-13/15 : anti-escalade de rôle / self-service RLS / RPC
 * atomiques service_role-only / idempotence checkout).
 *
 * ⚠️ LIMITATION ASSUMÉE ET DOCUMENTÉE — À LIRE AVANT DE FAIRE CONFIANCE À
 * CE FICHIER : ces tests n'exécutent AUCUNE requête contre un vrai
 * Postgres. Ils vérifient seulement que le TEXTE des migrations contient
 * encore les clauses de sécurité critiques (policy RLS, REVOKE/GRANT,
 * WITH CHECK) — un verrou anti-régression au niveau du fichier, pas une
 * preuve que la policy produit l'effet attendu une fois appliquée en base.
 *
 * Cette distinction n'est PAS théorique : la migration 022 existe
 * précisément parce que la policy `reviews_own_insert` de la migration 019
 * était, en apparence, du SQL syntaxiquement correct et sémantiquement
 * juste — mais n'a "manifestement jamais pris" une fois appliquée en
 * production (cf. commentaire en tête de 022_fix_reviews_insert_policy.sql,
 * probable collage tronqué). Un test purement textuel sur 019 seule
 * n'aurait rien détecté : le texte était bon, l'application en base ne
 * l'était pas. Seul un test d'intégration contre un vrai Postgres (RLS
 * réellement appliquée, requêtes envoyées avec différents rôles/JWT)
 * aurait pu attraper cette classe de bug — voir le rapport QA final pour
 * la recommandation d'infrastructure de test correspondante (tentative de
 * `supabase start` documentée : bloquée dans cet environnement, moteur
 * Docker Desktop injoignable).
 *
 * Tant que cette infrastructure n'existe pas, ces tests jouent un rôle
 * complémentaire réel : ils empêchent qu'un futur refactor SQL supprime ou
 * affaiblisse silencieusement une clause de sécurité déjà écrite, et ils
 * documentent noir sur blanc l'intention de sécurité de chaque migration.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(__dirname, '../../../supabase/migrations');

function readMigration(filename: string): string {
  return readFileSync(join(MIGRATIONS_DIR, filename), 'utf-8');
}

describe('Migration 018 — anti-escalade de rôle sur users', () => {
  const sql = readMigration('018_fix_users_self_role_escalation.sql');

  it('bloque un non-admin qui modifie sa PROPRE ligne ET change role/points/tier', () => {
    expect(sql).toMatch(/auth\.uid\(\)\s*=\s*OLD\.id/);
    expect(sql).toMatch(/NOT\s+public\.is_admin\(\)/);
    expect(sql).toMatch(/NEW\.role\s+IS\s+DISTINCT\s+FROM\s+OLD\.role/);
    expect(sql).toMatch(/NEW\.points\s+IS\s+DISTINCT\s+FROM\s+OLD\.points/);
    expect(sql).toMatch(/NEW\.tier\s+IS\s+DISTINCT\s+FROM\s+OLD\.tier/);
    expect(sql).toMatch(/RAISE\s+EXCEPTION/i);
  });

  it('le trigger tourne bien BEFORE UPDATE sur public.users (pas AFTER — sinon la mutation serait déjà commise)', () => {
    expect(sql).toMatch(/CREATE\s+TRIGGER\s+trg_guard_users_self_role_escalation\s+BEFORE\s+UPDATE\s+ON\s+public\.users/i);
  });

  it('la fonction de garde est SECURITY DEFINER (auth.uid()/is_admin() doivent voir le contexte de l\'appelant, pas du propriétaire)', () => {
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.guard_users_self_role_escalation[\s\S]*?SECURITY\s+DEFINER/i);
  });
});

describe('Migration 019 — orders/tryon_quotas/reviews (+ RPC consume_tryon_quota)', () => {
  const sql = readMigration('019_fix_orders_tryon_reviews_rls.sql');

  it('supprime la policy qui autorisait un client à insérer directement dans orders', () => {
    expect(sql).toMatch(/DROP\s+POLICY\s+IF\s+EXISTS\s+"orders_user_insert"\s+ON\s+orders/i);
  });

  it('supprime la policy qui autorisait un client à s\'auto-attribuer un quota tryon illimité', () => {
    expect(sql).toMatch(/DROP\s+POLICY\s+IF\s+EXISTS\s+"tryon_quotas_self_update"\s+ON\s+tryon_quotas/i);
  });

  it('consume_tryon_quota est SECURITY DEFINER et révoqué pour anon/authenticated, réservé à service_role', () => {
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.consume_tryon_quota[\s\S]*?SECURITY\s+DEFINER/i);
    expect(sql).toMatch(/REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.consume_tryon_quota\(uuid\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i);
    expect(sql).toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.consume_tryon_quota\(uuid\)\s+TO\s+service_role/i);
  });

  it('consume_tryon_quota est atomique (UPDATE conditionnel unique, pas de lire-puis-écrire JS)', () => {
    // Le garde-fou métier est le WHERE dans le même UPDATE, pas un SELECT
    // préalable suivi d'un second UPDATE calculé côté appelant.
    expect(sql).toMatch(/UPDATE\s+tryon_quotas[\s\S]*?WHERE[\s\S]*?used_count\s*<\s*(?:tryon_quotas\.)?granted/i);
  });

  it("resserre (au lieu de supprimer) l'INSERT reviews : status doit être 'pending' et verified_purchase nécessite une commande livrée réelle", () => {
    expect(sql).toMatch(/CREATE\s+POLICY\s+"reviews_own_insert"\s+ON\s+reviews[\s\S]*?FOR\s+INSERT\s+WITH\s+CHECK/i);
    expect(sql).toMatch(/status\s*=\s*'pending'/);
    expect(sql).toMatch(/verified_purchase\s*=\s*false/);
    expect(sql).toMatch(/o\.status\s*=\s*'delivered'/);
    expect(sql).toMatch(/o\.user_id\s*=\s*auth\.uid\(\)/);
  });
});

describe('Migration 022 — réapplication du verrou reviews_own_insert (régression trouvée sur la 019)', () => {
  const sql019 = readMigration('019_fix_orders_tryon_reviews_rls.sql');
  const sql022 = readMigration('022_fix_reviews_insert_policy.sql');

  function extractReviewsPolicyBody(sql: string): string {
    const match = sql.match(/CREATE\s+POLICY\s+"reviews_own_insert"[\s\S]*?FOR\s+INSERT\s+WITH\s+CHECK\s*\(([\s\S]*?)\);/i);
    if (!match || !match[1]) throw new Error('Policy reviews_own_insert introuvable dans le fichier fourni');
    return match[1].replace(/\s+/g, ' ').trim();
  }

  it('022 recrée la policy reviews_own_insert avec exactement le même WITH CHECK que 019 (pas de divergence introduite en la recollant)', () => {
    expect(extractReviewsPolicyBody(sql022)).toBe(extractReviewsPolicyBody(sql019));
  });

  it('022 commence bien par DROP POLICY IF EXISTS avant de la recréer (idempotent si rejouée)', () => {
    expect(sql022).toMatch(/DROP\s+POLICY\s+IF\s+EXISTS\s+"reviews_own_insert"\s+ON\s+reviews/i);
  });
});

describe('Migration 020 — RPC atomiques increment_user_points / restore_stock', () => {
  const sql = readMigration('020_atomic_points_and_stock_restore.sql');

  it('increment_user_points est SECURITY DEFINER, révoqué pour anon/authenticated, réservé à service_role', () => {
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.increment_user_points[\s\S]*?SECURITY\s+DEFINER/i);
    expect(sql).toMatch(/REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.increment_user_points\(uuid,\s*int\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i);
    expect(sql).toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.increment_user_points\(uuid,\s*int\)\s+TO\s+service_role/i);
  });

  it('restore_stock est SECURITY DEFINER, révoqué pour anon/authenticated, réservé à service_role', () => {
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.restore_stock[\s\S]*?SECURITY\s+DEFINER/i);
    expect(sql).toMatch(/REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.restore_stock\(uuid,\s*uuid,\s*int\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i);
    expect(sql).toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.restore_stock\(uuid,\s*uuid,\s*int\)\s+TO\s+service_role/i);
  });

  it('increment_user_points fait l\'incrément dans le même UPDATE (atomique, pas de SELECT puis UPDATE séparés)', () => {
    expect(sql).toMatch(/UPDATE\s+users\s+SET\s+points\s*=\s*points\s*\+\s*p_amount/i);
  });
});

describe('Migration 021 — idempotence de place_order', () => {
  const sql = readMigration('021_checkout_idempotency_key.sql');

  it('pose une contrainte UNIQUE (index partiel) sur idempotency_key', () => {
    expect(sql).toMatch(/CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_orders_idempotency_key\s+ON\s+orders\s*\(idempotency_key\)\s+WHERE\s+idempotency_key\s+IS\s+NOT\s+NULL/i);
  });

  it('un rejeu avec une clé déjà connue renvoie la commande existante au lieu d\'en créer une seconde', () => {
    expect(sql).toMatch(/SELECT\s+id,\s*subtotal_cents\s+INTO\s+v_existing_id,\s*v_existing_subtotal\s+FROM\s+orders\s+WHERE\s+idempotency_key\s*=\s*p_idempotency_key/i);
    expect(sql).toMatch(/IF\s+FOUND\s+THEN[\s\S]*?'idempotent_replay',\s*true/i);
  });

  it('une vraie course (deux inserts quasi simultanés avec la même clé) est rattrapée par le handler unique_violation, pas par une erreur brute', () => {
    expect(sql).toMatch(/EXCEPTION\s+WHEN\s+unique_violation\s+THEN[\s\S]*?'idempotent_replay',\s*true/i);
  });

  it('place_order reste réservé à service_role (jamais appelable par un client direct, cohérent avec le calcul serveur du prix/stock)', () => {
    expect(sql).toMatch(/REVOKE\s+EXECUTE\s+ON\s+FUNCTION\s+public\.place_order\([\s\S]*?\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i);
    expect(sql).toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.place_order\([\s\S]*?\)\s+TO\s+service_role/i);
  });

  it('l\'ancienne signature à 4 arguments (sans idempotency_key) est explicitement supprimée (pas de fonction fantôme rappelable)', () => {
    expect(sql).toMatch(/DROP\s+FUNCTION\s+IF\s+EXISTS\s+public\.place_order\(JSONB,\s*UUID,\s*TEXT,\s*TEXT\)\s*;/i);
  });
});

describe('Migration 025 — programme de parrainage', () => {
  const sql = readMigration('025_referral_program.sql');

  it('étend le garde-fou anti-escalade (018) à referred_by et referral_code (2e chemin de fraude sinon ouvert via users_update_own)', () => {
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.guard_users_self_role_escalation[\s\S]*?SECURITY\s+DEFINER/i);
    expect(sql).toMatch(/NEW\.referred_by\s+IS\s+DISTINCT\s+FROM\s+OLD\.referred_by/);
    expect(sql).toMatch(/NEW\.referral_code\s+IS\s+DISTINCT\s+FROM\s+OLD\.referral_code/);
  });

  it('credit_referral_reward est SECURITY DEFINER, révoqué pour anon/authenticated, réservé à service_role', () => {
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.credit_referral_reward[\s\S]*?SECURITY\s+DEFINER/i);
    expect(sql).toMatch(/REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.credit_referral_reward\(uuid\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i);
    expect(sql).toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.credit_referral_reward\(uuid\)\s+TO\s+service_role/i);
  });

  it('credit_referral_reward fait la transition pending → rewarded dans un UPDATE conditionnel unique (idempotent contre un webhook rejoué)', () => {
    expect(sql).toMatch(/UPDATE\s+public\.referrals[\s\S]*?SET\s+status\s*=\s*'rewarded'[\s\S]*?WHERE\s+referred_id\s*=\s*p_referred_id\s+AND\s+status\s*=\s*'pending'/i);
    expect(sql).toMatch(/IF\s+v_referrer_id\s+IS\s+NULL\s+THEN\s+RETURN\s+false/i);
  });

  it('referrals : un filleul ne peut être parrainé qu\'une fois (referred_id UNIQUE) et l\'auto-parrainage est bloqué par contrainte', () => {
    expect(sql).toMatch(/referred_id\s+UUID\s+NOT\s+NULL\s+UNIQUE\s+REFERENCES\s+public\.users\(id\)/i);
    expect(sql).toMatch(/CONSTRAINT\s+referrals_no_self_referral\s+CHECK\s*\(referrer_id\s*<>\s*referred_id\)/i);
  });

  it('referrals : RLS activée, lecture limitée à ses propres filleuls (referrer_id = auth.uid()), aucune policy d\'écriture pour anon/authenticated', () => {
    expect(sql).toMatch(/ALTER\s+TABLE\s+public\.referrals\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i);
    expect(sql).toMatch(/CREATE\s+POLICY\s+"referrals_referrer_select"\s+ON\s+public\.referrals\s+FOR\s+SELECT\s+USING\s*\(auth\.uid\(\)\s*=\s*referrer_id\)/i);
    expect(sql).not.toMatch(/CREATE\s+POLICY[\s\S]*?ON\s+public\.referrals\s+FOR\s+(INSERT|UPDATE|DELETE)/i);
  });

  it('handle_new_user résout le code de parrainage côté serveur (SECURITY DEFINER) et ne bloque jamais l\'inscription si le code est absent/invalide', () => {
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.handle_new_user[\s\S]*?SECURITY\s+DEFINER/i);
    expect(sql).toMatch(/v_ref_input\s*:=\s*NULLIF\(upper\(trim\(NEW\.raw_user_meta_data->>'referral_code'\)\),\s*''\)/i);
    expect(sql).toMatch(/IF\s+v_referrer_id\s*=\s*NEW\.id\s+THEN\s+v_referrer_id\s*:=\s*NULL/i);
  });
});

describe('Migration 026 — rate-limit persistant (api_rate_limits + consume_rate_limit)', () => {
  const sql = readMigration('026_api_rate_limits.sql');

  it('la table est fermée à anon/authenticated : RLS activée, aucune policy, privilèges révoqués', () => {
    expect(sql).toMatch(/ALTER\s+TABLE\s+public\.api_rate_limits\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i);
    expect(sql).toMatch(/REVOKE\s+ALL\s+ON\s+TABLE\s+public\.api_rate_limits\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i);
    expect(sql).not.toMatch(/CREATE\s+POLICY/i);
  });

  it('consume_rate_limit est SECURITY DEFINER (search_path figé), révoquée pour anon/authenticated et réservée à service_role', () => {
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.consume_rate_limit[\s\S]*?SECURITY\s+DEFINER[\s\S]*?SET\s+search_path\s*=\s*public/i);
    expect(sql).toMatch(/REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.consume_rate_limit\(TEXT,\s*INTEGER,\s*INTEGER\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i);
    expect(sql).toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.consume_rate_limit\(TEXT,\s*INTEGER,\s*INTEGER\)\s+TO\s+service_role/i);
  });

  it('le compteur est atomique (INSERT ... ON CONFLICT DO UPDATE, pas de lire-puis-écrire) et plafonné à p_max + 1', () => {
    expect(sql).toMatch(/INSERT\s+INTO\s+public\.api_rate_limits[\s\S]*?ON\s+CONFLICT\s*\(key\)\s*DO\s+UPDATE/i);
    expect(sql).toMatch(/LEAST\(r\.hits\s*\+\s*1,\s*p_max\s*\+\s*1\)/i);
  });
});
