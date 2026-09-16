/**
 * tRPC router admin.flags — feature flags (table `feature_flags`).
 */

import { z } from 'zod';
import { router, adminProcedure } from '../../init';
import { TRPCError } from '@trpc/server';

export const adminFlagsRouter = router({
  // ─── Liste des feature flags ─────────────────────
  listFlags: adminProcedure.query(async ({ ctx }) => {
    const { data, error } = await ctx.supabase
      .from('feature_flags')
      .select('key, enabled, description, updated_at')
      .order('key', { ascending: true });

    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
    return data ?? [];
  }),

  // ─── Toggle feature flag ─────────────────────────
  toggleFlag: adminProcedure
    .input(z.object({
      key: z.string(),
      enabled: z.boolean(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { error } = await ctx.supabase
        .from('feature_flags')
        .update({
          enabled: input.enabled,
          updated_at: new Date().toISOString(),
          updated_by: ctx.user.id,
        })
        .eq('key', input.key);

      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      return { ok: true };
    }),
});
