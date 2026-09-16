import type { SupabaseClient } from '@supabase/supabase-js';

/* ════════════════════════════════════════════════════════════════════════
   Programme de parrainage — Glory Club (décision Fresnel, 2026-09-16)
   ════════════════════════════════════════════════════════════════════════
   Paramètres ajustables — DEUX valeurs à tenir en synchro avec la partie
   SQL (supabase/migrations/025_referral_program.sql), qui reste la SOURCE
   DE VÉRITÉ du crédit réel. Ces constantes ne pilotent que l'affichage/
   l'estimation côté UI (referralStats, FideliteRiot) : changer un chiffre
   ici SANS changer aussi le littéral SQL correspondant désynchronise
   l'affichage du crédit réellement versé.

   - REFERRAL_REFERRED_POINTS → littéral "100" dans handle_new_user()
   - REFERRAL_REFERRER_POINTS → littéral "150" dans credit_referral_reward()
*/
export const REFERRAL_REFERRED_POINTS = 100; // filleul, à l'inscription via lien/code valide
export const REFERRAL_REFERRER_POINTS = 150; // parrain, à la 1ère commande PAYÉE du filleul

/* Crédite le parrain (+150 pts) quand la 1ère commande du filleul est
   confirmée payée. Appelée depuis :
   - /api/checkout (branche payment_method === 'cod', déjà considérée
     payée immédiatement ailleurs dans ce projet)
   - src/lib/email/order-confirmation.ts (stripe/fedapay, appelé par les
     webhooks au moment où le paiement est réellement confirmé)

   Idempotent par construction : la RPC credit_referral_reward fait un
   UPDATE ... WHERE status = 'pending' atomique côté DB (migration 025) —
   un webhook rejoué ou une commande ultérieure du même filleul ne peut
   jamais créditer le parrain deux fois. Ne fait jamais échouer l'appelant
   (best-effort, comme awardLoyaltyPoints/restoreOrderStock). */
export async function creditReferralReward(admin: SupabaseClient, referredUserId: string): Promise<boolean> {
  const { data, error } = await admin.rpc('credit_referral_reward', { p_referred_id: referredUserId });
  if (error) {
    console.error('[creditReferralReward] échec RPC credit_referral_reward:', error.message);
    return false;
  }
  return Boolean(data);
}
