-- ════════════════════════════════════════════════════════════════════════
-- Migration 026 — Rate-limit PERSISTANT pour les endpoints payants (DeepSeek)
-- ════════════════════════════════════════════════════════════════════════
--
-- Pourquoi : `src/lib/rate-limit.ts` est un compteur EN MÉMOIRE. Sur Vercel
-- (serverless), chaque instance a son propre compteur, remis à zéro à chaque
-- démarrage à froid : « 10 messages / h / IP » devient en pratique « 10 par
-- instance », sans aucun plafond global. L'endpoint public `elodie.chat`
-- (aucune authentification) appelle DeepSeek à la charge de Fresnel : un bot
-- peut donc consommer sans limite réelle.
--
-- Cette migration ajoute un compteur partagé en base, atomique, à fenêtre
-- fixe, utilisé par `src/lib/rate-limit-persistent.ts`.
--
-- Sécurité :
--   - la table n'a AUCUNE policy RLS : anon/authenticated ne peuvent rien y
--     lire ni écrire (service_role contourne la RLS) ;
--   - la fonction est SECURITY DEFINER avec `search_path` figé, et son
--     EXECUTE est réservé à service_role (sinon un visiteur pourrait appeler
--     le RPC avec ses propres clés pour remplir/vider les compteurs d'autrui).
--
-- Atomicité : un seul INSERT ... ON CONFLICT DO UPDATE — aucun
-- lire-puis-écrire côté JS, donc aucune course entre instances.
--
-- Fenêtres supportées : jusqu'à 7 jours (purge opportuniste des lignes plus
-- vieilles que 7 jours).

CREATE TABLE IF NOT EXISTS public.api_rate_limits (
  key          TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL DEFAULT now(),
  hits         INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_api_rate_limits_window_start
  ON public.api_rate_limits (window_start);

ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.api_rate_limits FROM PUBLIC, anon, authenticated;

-- Consomme 1 « jeton » pour `p_key`. Renvoie true si l'appel est autorisé
-- (compteur ≤ p_max dans la fenêtre courante), false sinon.
-- Les appels refusés incrémentent aussi le compteur, plafonné à p_max + 1
-- (pas de dépassement d'entier sous attaque).
CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_key TEXT,
  p_max INTEGER,
  p_window_seconds INTEGER
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hits INTEGER;
BEGIN
  IF p_key IS NULL OR length(p_key) = 0 OR length(p_key) > 200
     OR p_max IS NULL OR p_max < 1
     OR p_window_seconds IS NULL OR p_window_seconds < 1 OR p_window_seconds > 604800 THEN
    RAISE EXCEPTION 'consume_rate_limit: arguments invalides';
  END IF;

  INSERT INTO public.api_rate_limits AS r (key, window_start, hits)
  VALUES (p_key, now(), 1)
  ON CONFLICT (key) DO UPDATE SET
    window_start = CASE
      WHEN r.window_start <= now() - make_interval(secs => p_window_seconds) THEN now()
      ELSE r.window_start
    END,
    hits = CASE
      WHEN r.window_start <= now() - make_interval(secs => p_window_seconds) THEN 1
      ELSE LEAST(r.hits + 1, p_max + 1)
    END
  RETURNING hits INTO v_hits;

  -- Purge opportuniste (~1 appel sur 100) : borne la taille de la table même
  -- sous une rafale d'IP distinctes.
  IF random() < 0.01 THEN
    DELETE FROM public.api_rate_limits WHERE window_start < now() - interval '7 days';
  END IF;

  RETURN v_hits <= p_max;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;
