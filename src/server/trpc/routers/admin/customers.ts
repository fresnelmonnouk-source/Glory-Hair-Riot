/**
 * tRPC router admin.customers — liste clients, détail (profil + commandes +
 * essais virtuels) et changement de rôle.
 */

import { z } from 'zod';
import { router, adminProcedure } from '../../init';
import { TRPCError } from '@trpc/server';

export const adminCustomersRouter = router({
  // ─── Liste clients ───────────────────────────────
  listCustomers: adminProcedure
    .input(z.object({
      limit: z.number().min(1).max(100).default(20),
      offset: z.number().min(0).default(0),
      tier: z.enum(['all', 'bronze', 'argent', 'or', 'vip']).default('all'),
    }))
    .query(async ({ ctx, input }) => {
      let q = ctx.supabase
        .from('users')
        .select('id, email, full_name, role, points, tier, newsletter, created_at', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(input.offset, input.offset + input.limit - 1);

      if (input.tier !== 'all') {
        q = q.eq('tier', input.tier);
      }

      const { data, count, error } = await q;
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });

      return { items: data ?? [], total: count ?? 0 };
    }),

  // ─── Promote user to admin ───────────────────────
  setUserRole: adminProcedure
    .input(z.object({
      userId: z.string().uuid(),
      role: z.enum(['customer', 'admin', 'support']),
    }))
    .mutation(async ({ ctx, input }) => {
      // Garde-fou : un admin ne peut pas s'auto-démote (laisser au moins 1 admin)
      if (input.userId === ctx.user.id && input.role !== 'admin') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Vous ne pouvez pas vous retirer le rôle admin vous-même. Demandez à un autre admin.',
        });
      }
      const { error } = await ctx.supabase
        .from('users')
        .update({ role: input.role })
        .eq('id', input.userId);

      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      return { ok: true };
    }),

  // ─── Détail d'un client ──────────────────────────
  // Profil complet + ses commandes récentes (requête séparée sur orders,
  // pas de FK inverse pratique à joindre proprement ici) + son historique
  // d'essai virtuel (tryon_results). Nécessite la policy admin sur
  // tryon_results ajoutée par la migration 011 (aucune policy admin
  // n'existait avant — seul le propriétaire ou un essai "shared" étaient
  // lisibles, cf. migration 001).
  customerDetails: adminProcedure
    .input(z.object({ userId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const { data: profile, error: profileError } = await ctx.supabase
        .from('users')
        .select('id, email, full_name, avatar_url, phone, street_address, city, postal_code, country, role, points, tier, newsletter, accepts_marketing, created_at')
        .eq('id', input.userId)
        .maybeSingle();
      if (profileError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: profileError.message });
      if (!profile) throw new TRPCError({ code: 'NOT_FOUND', message: 'Client introuvable.' });

      const { data: orders, error: ordersError } = await ctx.supabase
        .from('orders')
        .select('id, status, total_cents, created_at')
        .eq('user_id', input.userId)
        .order('created_at', { ascending: false })
        .limit(20);
      if (ordersError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: ordersError.message });

      const { data: tryons, error: tryonsError } = await ctx.supabase
        .from('tryon_results')
        .select('id, wig_id, snapshot_url, shared, created_at, wigs(name, slug)')
        .eq('user_id', input.userId)
        .order('created_at', { ascending: false })
        .limit(20);
      if (tryonsError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: tryonsError.message });

      return { profile, orders: orders ?? [], tryons: tryons ?? [] };
    }),
});
