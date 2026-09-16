/**
 * tRPC router admin.dashboard — KPIs et statistiques avancées.
 *
 * Endpoints :
 * - kpis : 4 KPIs (CA 24h, Commandes 24h, Essais 24h, Panier moyen)
 * - getStatistics : page /admin/analytics (CA, top produits, catégories, statuts)
 */

import { z } from 'zod';
import { router, adminProcedure } from '../../init';
import { TRPCError } from '@trpc/server';
import { REVENUE_ORDER_FILTER } from './_shared';

export const adminDashboardRouter = router({
  // ─── Dashboard KPIs ──────────────────────────────
  kpis: adminProcedure.query(async ({ ctx }) => {
    const supabase = ctx.supabase;
    const last24h = new Date(Date.now() - 24 * 3600_000).toISOString();
    const prev24h = new Date(Date.now() - 48 * 3600_000).toISOString();

    // CA + count commandes 24h — exclut les paiements en ligne (stripe/
    // fedapay) encore 'pending' (webhook de confirmation pas encore reçu,
    // migration 012) pour ne pas surestimer le CA, mais garde le paiement à
    // la livraison (payment_method='cod') dès la commande passée — c'est
    // une vente réelle, rien à confirmer en ligne, seul le cash arrive plus
    // tard. Exclut toujours les commandes annulées.
    const { data: recent } = await supabase
      .from('orders')
      .select('total_cents, created_at')
      .or(REVENUE_ORDER_FILTER)
      .gte('created_at', last24h);

    const { data: prevDay } = await supabase
      .from('orders')
      .select('total_cents')
      .or(REVENUE_ORDER_FILTER)
      .gte('created_at', prev24h)
      .lt('created_at', last24h);

    const ca24h = (recent ?? []).reduce((sum, o) => sum + (o.total_cents ?? 0), 0);
    const caPrev = (prevDay ?? []).reduce((sum, o) => sum + (o.total_cents ?? 0), 0);
    const ordersCount = recent?.length ?? 0;
    const ordersPrev = prevDay?.length ?? 0;
    const avgBasket = ordersCount > 0 ? Math.round(ca24h / ordersCount) : 0;

    // Essais virtuels 24h (depuis tryon_results)
    const { count: tryonCount } = await supabase
      .from('tryon_results')
      .select('id', { count: 'exact', head: true })
      .gte('created_at', last24h);

    return {
      ca: {
        value: Math.round(ca24h / 100), // cents → euros
        delta: caPrev > 0 ? Math.round(((ca24h - caPrev) / caPrev) * 100) : 0,
      },
      orders: {
        value: ordersCount,
        delta: ordersCount - ordersPrev,
      },
      tryon: {
        value: tryonCount ?? 0,
        delta: 0, // TODO : calcul vs prev 24h
      },
      avgBasket: {
        value: Math.round(avgBasket / 100),
        delta: 0,
      },
    };
  }),

  // ─── Statistiques avancées (page /admin/analytics) ──
  // Port du pattern getStatistics de Sandy Stylish, adapté au schéma
  // wigs/orders/order_items — remplace le stub "Bientôt disponible" (gap
  // #9 de l'audit de parité).
  getStatistics: adminProcedure
    .input(z.object({ days: z.union([z.literal(30), z.literal(90), z.literal(365)]).default(30) }))
    .query(async ({ ctx, input }) => {
      const supabase = ctx.supabase;
      const since = new Date(Date.now() - input.days * 24 * 3600_000).toISOString();

      const { data: orders, error: ordersErr } = await supabase
        .from('orders')
        .select('id, status, payment_method, total_cents, created_at')
        .gte('created_at', since);

      if (ordersErr) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: ordersErr.message });

      const statusCounts = new Map<string, number>();
      const revenueOrderIds: string[] = [];
      let revenue = 0;

      for (const o of orders ?? []) {
        statusCounts.set(o.status, (statusCounts.get(o.status) ?? 0) + 1);
        const isRevenue = o.status === 'cancelled'
          ? false
          : (o.payment_method === 'cod' || ['paid', 'shipped', 'delivered'].includes(o.status));
        if (isRevenue) {
          revenueOrderIds.push(o.id);
          revenue += o.total_cents ?? 0;
        }
      }

      const statusSplit = [...statusCounts.entries()]
        .map(([status, count]) => ({ status, count }))
        .sort((a, b) => b.count - a.count);

      const ordersCount = revenueOrderIds.length;
      const averageBasket = ordersCount > 0 ? Math.round(revenue / ordersCount) : 0;

      if (revenueOrderIds.length === 0) {
        return { periodDays: input.days, revenue: 0, ordersCount: 0, itemsSold: 0, averageBasket: 0, topProducts: [], categories: [], statusSplit };
      }

      // Découpé par lots de 300 IDs (audit perf 2026-09-13) : un `.in()`
      // sur toute la liste construit une URL GET PostgREST dont la longueur
      // grandit avec le volume de commandes de la période — sur 365 jours à
      // fort volume, ça cassait net (pas juste ralentissait) plutôt qu'une
      // limite progressive. Même stratégie de chunking que l'envoi
      // newsletter (Resend Batch), qui a le même genre de contrainte.
      type ItemRow = { wig_id: string; quantity: number; unit_price_cents: number; wigs: { name: string; category: string }[] | null };
      const ORDER_IDS_CHUNK = 300;
      const rows: ItemRow[] = [];
      for (let i = 0; i < revenueOrderIds.length; i += ORDER_IDS_CHUNK) {
        const chunk = revenueOrderIds.slice(i, i + ORDER_IDS_CHUNK);
        const { data: chunkItems, error: chunkErr } = await supabase
          .from('order_items')
          .select('wig_id, quantity, unit_price_cents, wigs(name, category)')
          .in('order_id', chunk);
        if (chunkErr) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: chunkErr.message });
        rows.push(...((chunkItems ?? []) as unknown as ItemRow[]));
      }

      let itemsSold = 0;
      const byWig = new Map<string, { name: string; quantity: number; revenue: number }>();
      const byCategory = new Map<string, number>();

      for (const it of rows) {
        const wig = it.wigs?.[0];
        const name = wig?.name ?? 'Produit supprimé';
        const qty = it.quantity ?? 0;
        const lineRevenue = (it.unit_price_cents ?? 0) * qty;
        itemsSold += qty;

        const entry = byWig.get(it.wig_id) ?? { name, quantity: 0, revenue: 0 };
        entry.quantity += qty;
        entry.revenue += lineRevenue;
        byWig.set(it.wig_id, entry);

        if (wig?.category) {
          byCategory.set(wig.category, (byCategory.get(wig.category) ?? 0) + qty);
        }
      }

      const topProducts = [...byWig.values()]
        .sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue)
        .slice(0, 6);

      const categorized = [...byCategory.values()].reduce((s, n) => s + n, 0);
      const categories = categorized > 0
        ? [...byCategory.entries()]
            .map(([code, quantity]) => ({ code, label: code, quantity, pct: Math.round((quantity / categorized) * 100) }))
            .sort((a, b) => b.quantity - a.quantity)
        : [];

      return { periodDays: input.days, revenue, ordersCount, itemsSold, averageBasket, topProducts, categories, statusSplit };
    }),
});
