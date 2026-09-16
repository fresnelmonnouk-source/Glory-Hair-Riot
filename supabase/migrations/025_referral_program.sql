-- ════════════════════════════════════════════════════════════════════════
-- Migration 025 — Programme de parrainage Glory Club
-- ════════════════════════════════════════════════════════════════════════
-- Décision Fresnel (2026-09-16) : récompense en points de fidélité des deux
-- côtés, cohérent avec le système de paliers déjà en place (users.points/
-- users.tier, cf. src/lib/loyalty/award-points.ts).
--
-- Paramètres par défaut (voir aussi src/lib/loyalty/referral.ts, qui doit
-- rester en synchro avec les deux valeurs codées ci-dessous — ce fichier SQL
-- est la SOURCE DE VÉRITÉ du crédit réel, referral.ts n'en garde une copie
-- que pour l'affichage/l'estimation côté UI) :
--   - Filleul  : +100 pts, immédiatement à l'inscription via un lien/code
--     de parrainage valide (crédité dans handle_new_user, ci-dessous —
--     avant confirmation d'email : le compte auth.users existe dès l'appel
--     signUp, cf. /inscription).
--   - Parrain  : +150 pts, UNIQUEMENT quand la 1ère commande du filleul est
--     confirmée payée (credit_referral_reward, appelé depuis /api/checkout
--     pour cod et depuis order-confirmation.ts pour stripe/fedapay) —
--     jamais à la simple inscription, pour éviter la fraude aux faux
--     comptes filleuls.
--   - Un compte ne peut être parrainé qu'une fois : `referrals.referred_id`
--     est UNIQUE et `users.referred_by` n'est écrit qu'une seule fois, à la
--     création du compte (jamais réécrit ensuite par aucun chemin).
--   - Auto-parrainage impossible : CHECK (referrer_id <> referred_id) sur
--     `referrals`, + filet de sécurité dans handle_new_user.
--
-- Idempotence du crédit parrain : `credit_referral_reward` fait un UPDATE
-- ... WHERE status = 'pending' (transition atomique pending → rewarded) —
-- un webhook Stripe/FedaPay rejoué, ou un COD suivi d'un paiement en ligne
-- sur une commande ultérieure, ne peut jamais créditer le parrain deux fois
-- pour le même filleul. Même famille de garde atomique que
-- increment_user_points/restore_stock (migration 020).

-- ────────────────────────────────────────────────────────────────────────
-- 1. Colonnes users : referral_code (public, partageable) + referred_by
-- ────────────────────────────────────────────────────────────────────────

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS referral_code TEXT,
  ADD COLUMN IF NOT EXISTS referred_by UUID REFERENCES public.users(id);

-- Génère un code court et lisible : 8 caractères, majuscules + chiffres,
-- SANS les caractères ambigus à l'oral/à l'écran (0/O, 1/I) — un vrai UUID
-- serait illisible à partager oralement ou à retaper sur mobile.
CREATE OR REPLACE FUNCTION public.generate_referral_code()
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  v_chars TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_result TEXT := '';
  i INT;
BEGIN
  FOR i IN 1..8 LOOP
    v_result := v_result || substr(v_chars, floor(random() * length(v_chars) + 1)::int, 1);
  END LOOP;
  RETURN v_result;
END;
$$;

-- Backfill des comptes existants (colonne ajoutée après coup) avant de
-- pouvoir poser NOT NULL + UNIQUE.
DO $$
DECLARE
  r RECORD;
  v_code TEXT;
BEGIN
  FOR r IN SELECT id FROM public.users WHERE referral_code IS NULL LOOP
    LOOP
      v_code := public.generate_referral_code();
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.users WHERE referral_code = v_code);
    END LOOP;
    UPDATE public.users SET referral_code = v_code WHERE id = r.id;
  END LOOP;
END;
$$;

ALTER TABLE public.users ALTER COLUMN referral_code SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_referral_code_unique'
  ) THEN
    ALTER TABLE public.users ADD CONSTRAINT users_referral_code_unique UNIQUE (referral_code);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_users_referral_code ON public.users(referral_code);
CREATE INDEX IF NOT EXISTS idx_users_referred_by ON public.users(referred_by);

-- ────────────────────────────────────────────────────────────────────────
-- 2. Table referrals — trace qui a parrainé qui, évite le double crédit
-- ────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.referrals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  referred_id UUID NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'rewarded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  rewarded_at TIMESTAMPTZ,
  CONSTRAINT referrals_no_self_referral CHECK (referrer_id <> referred_id)
);

CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON public.referrals(referrer_id);

ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;

-- Lecture : chacun voit UNIQUEMENT ses propres filleuls (en tant que
-- referrer). Écriture réservée au service_role (aucune policy INSERT/
-- UPDATE/DELETE ci-dessous → refusée par défaut pour anon/authenticated,
-- même pattern que les RPC de points, migration 020).
CREATE POLICY "referrals_referrer_select" ON public.referrals
  FOR SELECT USING (auth.uid() = referrer_id);

CREATE POLICY "referrals_admin_all" ON public.referrals
  FOR ALL USING (public.is_admin());

-- ────────────────────────────────────────────────────────────────────────
-- 3. handle_new_user — étendu pour générer le code + résoudre le lien de
--    parrainage transmis au signUp (options.data.referral_code, cf.
--    /inscription) + créditer le filleul immédiatement (+100 pts)
-- ────────────────────────────────────────────────────────────────────────
-- Remplace la version de la migration 004 (dernière CREATE OR REPLACE en
-- date) — préserve tout son comportement existant (profil, quota tryon
-- granted=2, +50 pts signup) et ajoute la partie parrainage.
--
-- Le code saisi est résolu ICI (SECURITY DEFINER, table users complète)
-- plutôt que par un lookup anon côté client avant inscription : évite
-- d'exposer un endpoint public qui permettrait d'énumérer les codes
-- valides. Un code invalide/absent ne bloque jamais l'inscription — le
-- filleul est simplement créé sans parrain (fail-safe).

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_code TEXT;
  v_ref_input TEXT;
  v_referrer_id UUID;
BEGIN
  -- Code de parrainage du NOUVEAU compte (unique, généré une fois pour toutes).
  LOOP
    v_code := public.generate_referral_code();
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.users WHERE referral_code = v_code);
  END LOOP;

  -- Code de parrainage SAISI par ce nouveau compte au moment du signUp
  -- (query param ?ref=CODE de /inscription, transmis en
  -- options.data.referral_code — voir src/app/[lang]/(auth)/inscription).
  v_ref_input := NULLIF(upper(trim(NEW.raw_user_meta_data->>'referral_code')), '');
  IF v_ref_input IS NOT NULL THEN
    SELECT id INTO v_referrer_id FROM public.users WHERE referral_code = v_ref_input;
    -- Auto-parrainage : normalement impossible ici (NEW.id n'existe pas
    -- encore dans users à ce stade du lookup) — filet de sécurité explicite
    -- quand même, en plus du CHECK sur la table referrals.
    IF v_referrer_id = NEW.id THEN
      v_referrer_id := NULL;
    END IF;
  END IF;

  -- 1. Profil users (+100 pts additionnels si parrainage valide, EN PLUS
  --    des +50 pts de bienvenue déjà existants — décision Fresnel : les
  --    deux bonus se cumulent, ce n'est pas un remplacement).
  INSERT INTO public.users (id, email, full_name, newsletter, role, points, tier, referral_code, referred_by)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'prenom'),
    COALESCE((NEW.raw_user_meta_data->>'newsletter')::boolean, false),
    'customer',
    50 + CASE WHEN v_referrer_id IS NOT NULL THEN 100 ELSE 0 END,
    'bronze',
    v_code,
    v_referrer_id
  );

  -- 2. Quota tryon (2 essais Premium offerts au signup — migration 004)
  INSERT INTO public.tryon_quotas (user_id, granted, used_count)
  VALUES (NEW.id, 2, 0)
  ON CONFLICT (user_id) DO NOTHING;

  -- 3. Log points signup
  INSERT INTO public.glory_club_points_log (user_id, label, value, source)
  VALUES (NEW.id, 'Création de compte', 50, 'signup');

  -- 4. Parrainage : trace (status='pending', le parrain n'est PAS encore
  --    crédité) + crédit immédiat du filleul, logué séparément.
  IF v_referrer_id IS NOT NULL THEN
    INSERT INTO public.referrals (referrer_id, referred_id, status)
    VALUES (v_referrer_id, NEW.id, 'pending');

    INSERT INTO public.glory_club_points_log (user_id, label, value, source, reference_id)
    VALUES (NEW.id, 'Invitation d''une amie — bienvenue', 100, 'referral', v_referrer_id);
  END IF;

  RETURN NEW;
END;
$$;

-- ────────────────────────────────────────────────────────────────────────
-- 4. credit_referral_reward — RPC atomique, crédite le parrain (+150 pts)
--    à la 1ère commande payée du filleul. SECURITY DEFINER, service_role
--    uniquement — même pattern que increment_user_points (migration 020).
-- ────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.credit_referral_reward(p_referred_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_referrer_id UUID;
BEGIN
  -- Transition atomique pending → rewarded. La clause WHERE status='pending'
  -- garantit qu'un webhook rejoué (Stripe/FedaPay peuvent renvoyer le même
  -- événement) ne peut jamais créditer le parrain deux fois pour le même
  -- filleul : au 2e appel, 0 ligne mise à jour → v_referrer_id reste NULL.
  UPDATE public.referrals
  SET status = 'rewarded', rewarded_at = now()
  WHERE referred_id = p_referred_id AND status = 'pending'
  RETURNING referrer_id INTO v_referrer_id;

  IF v_referrer_id IS NULL THEN
    RETURN false; -- pas de parrainage en attente pour ce filleul (déjà récompensé, ou jamais parrainé)
  END IF;

  UPDATE public.users SET points = points + 150 WHERE id = v_referrer_id;

  INSERT INTO public.glory_club_points_log (user_id, label, value, source, reference_id)
  VALUES (v_referrer_id, 'Filleule parrainée — 1ère commande', 150, 'referral', p_referred_id);

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.credit_referral_reward(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_referral_reward(uuid) TO service_role;

-- ────────────────────────────────────────────────────────────────────────
-- 5. Ferme le 2e chemin d'auto-escalade : étend le garde-fou de la
--    migration 018 (self-update role/points/tier) à referred_by et
--    referral_code — sans ça, la policy "users_update_own" (001) laisse
--    n'importe quel compte connecté s'auto-attribuer un parrain factice
--    (update({referred_by: <complice>})) ou modifier son propre code, en
--    appelant l'API Supabase directement, sans jamais passer par le
--    trigger handle_new_user.
-- ────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.guard_users_self_role_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() = OLD.id
     AND NOT public.is_admin()
     AND (
       NEW.role IS DISTINCT FROM OLD.role
       OR NEW.points IS DISTINCT FROM OLD.points
       OR NEW.tier IS DISTINCT FROM OLD.tier
       OR NEW.referred_by IS DISTINCT FROM OLD.referred_by
       OR NEW.referral_code IS DISTINCT FROM OLD.referral_code
     ) THEN
    RAISE EXCEPTION 'Modification de role/points/tier/parrainage réservée aux admins.';
  END IF;
  RETURN NEW;
END;
$$;
-- (trigger trg_guard_users_self_role_escalation, migration 018, pointe déjà
-- sur cette fonction — CREATE OR REPLACE suffit, rien à recréer.)
