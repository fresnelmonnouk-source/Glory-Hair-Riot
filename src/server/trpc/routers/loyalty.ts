import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { router, protectedProcedure } from '../init';
import { REFERRAL_REFERRER_POINTS } from '@/lib/loyalty/referral';

/**
 * Router loyalty — historique RÉEL des points Glory Club.
 *
 * Remplace le `PTS_LOG` codé en dur de FideliteRiot.tsx (dates/commandes
 * fictives ne correspondant jamais au vrai solde de points affiché) — la
 * table `glory_club_points_log` existe et est déjà alimentée réellement
 * (signup +50 via handle_new_user, +10/€ via awardLoyaltyPoints à chaque
 * commande confirmée) mais n'était jamais lue par aucune page (audit
 * "retirer les données mockées", 2026-09-13).
 */
export const loyaltyRouter = router({
  pointsLog: protectedProcedure
    .input(z.object({ limit: z.number().int().positive().max(50).default(10) }).optional())
    .query(async ({ ctx, input }) => {
      const { data, error } = await ctx.supabase
        .from('glory_club_points_log')
        .select('id, label, value, source, created_at')
        .eq('user_id', ctx.user.id)
        .order('created_at', { ascending: false })
        .limit(input?.limit ?? 10);

      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      return data ?? [];
    }),

  /* Parrainage — code personnel + compteur de filleuls (migration 025).
     Lecture RLS-scopée (ctx.supabase = client authentifié comme l'user) :
     `users_select_own` pour le code, `referrals_referrer_select` pour la
     liste de filleuls. `pointsEarned` est une ESTIMATION (rewardedCount ×
     REFERRAL_REFERRER_POINTS au taux ACTUEL) — le détail exact de chaque
     crédit passé reste consultable ligne par ligne dans pointsLog
     ci-dessus, qui garde la valeur réellement versée au moment T. */
  referralStats: protectedProcedure.query(async ({ ctx }) => {
    const { data: profile, error: profileErr } = await ctx.supabase
      .from('users')
      .select('referral_code')
      .eq('id', ctx.user.id)
      .maybeSingle();

    if (profileErr) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: profileErr.message });

    const { data: referrals, error: referralsErr } = await ctx.supabase
      .from('referrals')
      .select('status')
      .eq('referrer_id', ctx.user.id);

    if (referralsErr) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: referralsErr.message });

    const rows = referrals ?? [];
    const rewardedCount = rows.filter((r) => r.status === 'rewarded').length;

    return {
      code: (profile as { referral_code: string } | null)?.referral_code ?? null,
      referredCount: rows.length,
      rewardedCount,
      pointsEarned: rewardedCount * REFERRAL_REFERRER_POINTS,
    };
  }),
});
