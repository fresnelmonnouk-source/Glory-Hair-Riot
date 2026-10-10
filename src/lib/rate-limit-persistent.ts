/**
 * Rate-limit PERSISTANT (partagé entre toutes les instances serverless).
 *
 * Complète `rate-limit.ts` (compteur en mémoire, par instance) pour les
 * endpoints qui appellent une API payante sans authentification. S'appuie sur
 * le RPC atomique `consume_rate_limit` (migration 026), réservé à service_role.
 *
 * Repli : si le RPC est indisponible (migration 026 pas encore appliquée,
 * base injoignable), on retombe sur le compteur en mémoire plutôt que de
 * couper la fonctionnalité — la protection est alors celle d'avant, jamais
 * pire. L'erreur est loguée pour que ça ne passe pas inaperçu.
 */

import { createServerSupabaseClient } from '@/lib/supabase/server';
import { checkLimit } from '@/lib/rate-limit';

export interface PersistentLimitResult {
  allowed: boolean;
  /** true si le compteur partagé en base a tranché, false si repli mémoire. */
  persistent: boolean;
}

export async function consumeRateLimit(
  key: string,
  max: number,
  windowMs: number,
): Promise<PersistentLimitResult> {
  try {
    const supabase = await createServerSupabaseClient(true);
    const { data, error } = await supabase.rpc('consume_rate_limit', {
      p_key: key,
      p_max: max,
      p_window_seconds: Math.max(1, Math.round(windowMs / 1000)),
    });
    if (error) throw new Error(error.message);
    if (typeof data !== 'boolean') throw new Error('réponse inattendue du RPC consume_rate_limit');
    return { allowed: data, persistent: true };
  } catch (err) {
    console.error('[rate-limit-persistent] repli sur le compteur mémoire :', err instanceof Error ? err.message : err);
    return { allowed: checkLimit(key, max, windowMs).allowed, persistent: false };
  }
}
