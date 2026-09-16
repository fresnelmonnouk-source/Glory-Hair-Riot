/**
 * tRPC router admin.orders — liste, détail et changement de statut des
 * commandes côté admin (distinct du routeur `orders` public/client).
 */

import { z } from 'zod';
import { router, adminProcedure } from '../../init';
import { TRPCError } from '@trpc/server';

export const adminOrdersRouter = router({
  // ─── Liste commandes (paginée) ──────────────────
  listOrders: adminProcedure
    .input(z.object({
      status: z.enum(['all', 'pending', 'paid', 'shipped', 'delivered', 'cancelled']).default('all'),
      limit: z.number().min(1).max(100).default(20),
      offset: z.number().min(0).default(0),
    }))
    .query(async ({ ctx, input }) => {
      let q = ctx.supabase
        .from('orders')
        .select('id, user_id, total_cents, status, created_at, users(full_name, email)', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(input.offset, input.offset + input.limit - 1);

      if (input.status !== 'all') {
        q = q.eq('status', input.status);
      }

      const { data, count, error } = await q;
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });

      return { items: data ?? [], total: count ?? 0 };
    }),

  // ─── Détail d'une commande ───────────────────────
  // NB : cette procédure existait déjà mais référençait des colonnes qui
  // n'existent pas dans le schéma réel (shipping_address, payment_intent_id,
  // order_items.price_at_purchase — cf. migration 001 : orders a
  // delivery_name/delivery_street/.../stripe_payment_intent_id/
  // fedapay_transaction_id, order_items a unit_price_cents). Le select
  // échouait donc systématiquement (colonne inconnue → error → NOT_FOUND).
  // Corrigé ici sur les vrais noms de colonnes pour que la page détail
  // (/admin/commandes/[id]) puisse effectivement charger une commande.
  orderDetails: adminProcedure
    .input(z.object({ orderId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const { data, error } = await ctx.supabase
        .from('orders')
        .select(`
          id, user_id, status,
          subtotal_cents, shipping_cents, discount_cents, total_cents,
          shipping_method, tracking_number,
          delivery_name, delivery_street, delivery_city, delivery_postal_code, delivery_country,
          payment_method, payment_status, stripe_payment_intent_id, fedapay_transaction_id,
          guest_email, guest_phone, notes, created_at, updated_at,
          users(full_name, email, phone),
          order_items(id, wig_id, variant_id, quantity, unit_price_cents, wigs(slug, name))
        `)
        .eq('id', input.orderId)
        .single();
      if (error) throw new TRPCError({ code: 'NOT_FOUND', message: 'Commande introuvable.' });
      return data;
    }),

  // ─── Update statut commande ──────────────────────
  setOrderStatus: adminProcedure
    .input(z.object({
      orderId: z.string().uuid(),
      status: z.enum(['pending', 'paid', 'shipped', 'delivered', 'cancelled']),
    }))
    .mutation(async ({ ctx, input }) => {
      const { error } = await ctx.supabase
        .from('orders')
        .update({ status: input.status, updated_at: new Date().toISOString() })
        .eq('id', input.orderId);
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      return { ok: true };
    }),
});
