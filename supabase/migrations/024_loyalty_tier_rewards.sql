-- ════════════════════════════════════════════════════════════════════════
-- Migration 024 — Glory Club : mécanisme réel derrière les paliers déjà
-- publiés (décision Fresnel, 2026-09-16)
-- ════════════════════════════════════════════════════════════════════════
--
-- Contexte : `users.tier` est affiché comme un fait acquis dans l'UI
-- (FidelitePanel dans CompteRiot.tsx, FideliteRiot.tsx, /admin/clients) avec
-- 4 paliers déjà PUBLIÉS et leurs récompenses :
--   Bronze : 0    à 500  pts → -5% sur la 1ère commande
--   Argent : 500  à 1500 pts → +1 essai Premium par mois
--   Or     : 1500 à 3000 pts → Livraison express offerte
--   VIP    : 3000 à 6000 pts → Atelier Paris 9 · pose VIP (au-delà de 6000,
--            reste VIP — pas de 5e palier, seuil ouvert vers le haut)
-- Chiffres/libellés INCHANGÉS ici (déjà corrects partout où ils sont
-- affichés) — cette migration construit le calcul, pas la copy.
--
-- ─── 1. Re-synchronisation tier ↔ points ──────────────────────────────────
-- Un trigger `user_tier_auto_update` avec EXACTEMENT ces seuils existe déjà
-- dans le texte de la migration 002 (BEFORE UPDATE OF points ON users).
-- On le RÉ-APPLIQUE ici de façon défensive (CREATE OR REPLACE + DROP/CREATE
-- TRIGGER, idempotent, même idiome que 002) plutôt que de supposer qu'il
-- est réellement actif en production : ce dépôt a un précédent documenté
-- (voir l'en-tête de 022_fix_reviews_insert_policy.sql) d'une policy SQL
-- syntaxiquement correcte dans le fichier de migration mais "manifestement
-- jamais prise" une fois appliquée en base (collage tronqué probable), et
-- aucun test d'intégration contre une vraie Postgres n'existe dans ce repo
-- pour le prouver dans un sens ou dans l'autre (cf. rls-migrations.test.ts,
-- même limitation assumée). Ré-appliquer un trigger identique est sans
-- risque (idempotent) ; ne pas le faire, si le doute de Fresnel est fondé,
-- laisserait le mécanisme de fidélité toujours cassé silencieusement.
CREATE OR REPLACE FUNCTION public.update_user_tier()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.tier := CASE
    WHEN NEW.points >= 3000 THEN 'vip'
    WHEN NEW.points >= 1500 THEN 'or'
    WHEN NEW.points >= 500  THEN 'argent'
    ELSE 'bronze'
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS user_tier_auto_update ON users;
CREATE TRIGGER user_tier_auto_update
  BEFORE UPDATE OF points ON users
  FOR EACH ROW EXECUTE FUNCTION public.update_user_tier();

-- Note : le tier ne baisse jamais "à la baisse" en dehors de ce que ce
-- trigger fait déjà naturellement — comme il recalcule tier à CHAQUE UPDATE
-- de points (pas seulement à la hausse), un remboursement/reprise de points
-- (`increment_user_points` avec un montant négatif, s'il est un jour
-- utilisé ainsi) ferait aussi redescendre le tier en conséquence. C'est le
-- comportement le plus honnête vis-à-vis du client (le tier reflète
-- toujours le solde réel de points) ; aucune règle métier "le tier ne
-- redescend jamais" n'a été demandée ni codée ici — à trancher séparément
-- si Fresnel veut un plancher "cliquet" (tier acquis à vie une fois atteint).

-- ─── 2. Palier Argent+ : +1 essai Premium ─────────────────────────────────
-- Vérifié avant d'écrire quoi que ce soit (src/lib/quota.ts,
-- src/app/api/tryon/route.ts, migration 019) : il n'existe AUCUN mécanisme
-- de reset mensuel du quota essai virtuel dans ce projet, pour AUCUN palier
-- — `tryon_quotas.granted` est un plafond À VIE fixé une seule fois à
-- l'inscription (handle_new_user, migration 004, granted=2), consommé de
-- façon permanente par `used_count` (consume_tryon_quota, migration 019).
-- Construire un vrai reset calendaire mensuel (cron + colonne de période)
-- serait un chantier distinct, non demandé ici ("ajoute +1 au quota de
-- base"). Le bonus Argent/Or/VIP est donc un +1 PERMANENT sur le plafond
-- EFFECTIF, calculé à la volée depuis `users.tier` à chaque appel (jamais
-- persisté dans `granted`) — donc toujours à jour si le tier change, sans
-- migration de données ni job de synchronisation à maintenir. Les paliers
-- supérieurs héritent de l'avantage Argent (Or et VIP inclus dans le CASE).
CREATE OR REPLACE FUNCTION public.consume_tryon_quota(p_user_id uuid)
RETURNS TABLE(allowed boolean, used_count int, granted int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_used int;
  v_granted int;
  v_tier text;
  v_bonus int;
BEGIN
  -- Auto-crée la ligne si absente (comptes créés avant le trigger
  -- d'auto-seed, migration 002/004) — même valeur par défaut (2) que
  -- handle_new_user.
  INSERT INTO tryon_quotas (user_id, granted, used_count)
  VALUES (p_user_id, 2, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT tier INTO v_tier FROM users WHERE id = p_user_id;
  v_bonus := CASE WHEN v_tier IN ('argent', 'or', 'vip') THEN 1 ELSE 0 END;

  -- Même UPDATE conditionnel atomique que 019 (pas de lire-puis-écrire) —
  -- seul le plafond comparé change : `granted + v_bonus` au lieu de
  -- `granted` seul.
  UPDATE tryon_quotas
  SET used_count = tryon_quotas.used_count + 1,
      last_used_at = now(),
      updated_at = now()
  WHERE tryon_quotas.user_id = p_user_id
    AND tryon_quotas.used_count < (tryon_quotas.granted + v_bonus)
  RETURNING tryon_quotas.used_count, (tryon_quotas.granted + v_bonus) INTO v_used, v_granted;

  IF v_used IS NULL THEN
    SELECT tq.used_count, (tq.granted + v_bonus) INTO v_used, v_granted
    FROM tryon_quotas tq WHERE tq.user_id = p_user_id;
    RETURN QUERY SELECT false, v_used, v_granted;
  ELSE
    RETURN QUERY SELECT true, v_used, v_granted;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_tryon_quota(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_tryon_quota(uuid) TO service_role;

-- ─── 3. Paliers Bronze (-5% 1ère commande) et Or/VIP (livraison express
-- offerte) : implémentés côté application (src/app/api/checkout/route.ts),
-- pas en SQL — ce sont des règles de calcul de prix au moment du checkout,
-- pas un état à persister. Voir le commentaire en tête de ce fichier route
-- pour le détail (non-cumul avec un code promo, choix documenté).
--
-- ─── 4. Palier VIP (Atelier Paris 9 · pose VIP) : AUCUNE automatisation —
-- un rendez-vous physique n'est pas automatisable par du code. Le badge de
-- tier VIP est déjà visible pour l'admin sur /admin/clients et
-- /admin/clients/[id] (vérifié, pas de changement nécessaire) ; le suivi
-- reste manuel/CRM par design.
