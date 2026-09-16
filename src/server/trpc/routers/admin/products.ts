/**
 * tRPC router admin.products — catalogue produits (wigs) côté admin :
 * liste avec stats de vente, assistant IA de fiche produit, CRUD.
 */

import { z } from 'zod';
import { router, adminProcedure } from '../../init';
import { TRPCError } from '@trpc/server';
import { REVENUE_ORDER_FILTER } from './_shared';
import {
  generateProductCopy,
  ProductCopyGenError,
} from '@/server/services/products/product-copy-gen';

export const adminProductsRouter = router({
  // ─── Liste produits avec stats ventes ────────────
  listProducts: adminProcedure
    .input(z.object({
      limit: z.number().min(1).max(50).default(20),
    }))
    .query(async ({ ctx, input }) => {
      const { data: wigs, error } = await ctx.supabase
        .from('wigs')
        .select('id, slug, name, base_price, stock_quantity, active, featured, category')
        .order('featured', { ascending: false })
        .limit(input.limit);

      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });

      // Calcul ventes par wig depuis order_items (en parallèle).
      // NB : référençait auparavant order_items.price_at_purchase, une colonne
      // inexistante (vraie colonne : unit_price_cents, cf. migration 001) — le
      // select échouait silencieusement (error ignorée), les stats de vente
      // affichaient donc toujours 0 sur /admin/produits. Même bug que celui
      // corrigé sur orderDetails ci-dessus, corrigé ici pour la même raison.
      //
      // Uniquement les commandes comptées comme CA (REVENUE_ORDER_FILTER,
      // même règle que kpis/getStatistics) — sinon un article commandé mais
      // jamais payé en ligne (webhook pas encore reçu, ou annulé) gonflerait
      // artificiellement ses ventes affichées.
      const wigIds = (wigs ?? []).map((w) => w.id);

      // Nom EN (migration 016, wig_translations) — best-effort : si la table
      // n'existe pas encore (migration pas appliquée), on retombe sur
      // name_en: null plutôt que de casser toute la page /admin/produits.
      const { data: translations } = wigIds.length === 0
        ? { data: [] as { wig_id: string; name: string }[] }
        : await ctx.supabase.from('wig_translations').select('wig_id, name').eq('locale', 'en').in('wig_id', wigIds);
      const nameEnByWig = new Map((translations ?? []).map((t) => [t.wig_id, t.name]));

      const { data: revenueOrders } = await ctx.supabase.from('orders').select('id').or(REVENUE_ORDER_FILTER);
      const revenueOrderIds = (revenueOrders ?? []).map((o) => o.id);

      // Découpé par lots (audit perf 2026-09-13, même raison que
      // getStatistics ci-dessus) : ici sans aucune fenêtre de date en plus
      // (tout l'historique de commandes), donc le risque de casser net sur
      // une longue URL PostgREST grandit encore plus vite avec le volume.
      type SaleRow = { wig_id: string; quantity: number; unit_price_cents: number };
      const ORDER_IDS_CHUNK = 300;
      const sales: SaleRow[] = [];
      if (wigIds.length > 0) {
        for (let i = 0; i < revenueOrderIds.length; i += ORDER_IDS_CHUNK) {
          const chunk = revenueOrderIds.slice(i, i + ORDER_IDS_CHUNK);
          const { data: chunkSales } = await ctx.supabase
            .from('order_items')
            .select('wig_id, quantity, unit_price_cents')
            .in('wig_id', wigIds)
            .in('order_id', chunk);
          sales.push(...((chunkSales ?? []) as SaleRow[]));
        }
      }

      const statsByWig = new Map<string, { units: number; revenue: number }>();
      for (const s of sales) {
        const cur = statsByWig.get(s.wig_id) ?? { units: 0, revenue: 0 };
        cur.units += s.quantity ?? 0;
        cur.revenue += (s.unit_price_cents ?? 0) * (s.quantity ?? 0);
        statsByWig.set(s.wig_id, cur);
      }

      return (wigs ?? []).map((w) => ({
        ...w,
        name_en: nameEnByWig.get(w.id) ?? null,
        sales: statsByWig.get(w.id) ?? { units: 0, revenue: 0 },
      }));
    }),

  // ─── Update produit (prix, stock, flags) ─────────
  updateProduct: adminProcedure
    .input(z.object({
      productId: z.string().uuid(),
      patch: z.object({
        name: z.string().min(1).max(200).optional(),
        // Nom anglais (migration 016, wig_translations) — la ligne FR de
        // cette table reste synchronisée depuis `name` ci-dessus (voir plus
        // bas) ; la ligne EN n'existe que si l'admin l'a renseignée ici.
        name_en: z.string().min(1).max(200).optional(),
        base_price: z.number().int().min(0).optional(),
        stock_quantity: z.number().int().min(0).optional(),
        active: z.boolean().optional(),
        featured: z.boolean().optional(),
      }),
    }))
    .mutation(async ({ ctx, input }) => {
      const { name_en, ...wigPatch } = input.patch;

      if (Object.keys(wigPatch).length > 0) {
        const { error } = await ctx.supabase
          .from('wigs')
          .update({ ...wigPatch, updated_at: new Date().toISOString() })
          .eq('id', input.productId);
        if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      }

      // Traductions (migration 016) : upsert plutôt qu'update, car la ligne
      // EN peut ne pas exister encore (le trigger d'auto-seed ne couvre que
      // le FR à la création — voir 016_wig_translations.sql). `slug` est
      // requis par la contrainte UNIQUE(locale, slug) : on réutilise celui
      // de `wigs` (identique dans les deux locales tant que le reste de
      // l'app ne résout pas encore par slug+locale, cf. Phase 1b en cours).
      // Colonnes non listées (description, etc.) sont préservées par
      // Postgres côté ON CONFLICT DO UPDATE — jamais écrasées à NULL.
      if (input.patch.name !== undefined || name_en !== undefined) {
        const { data: wigRow } = await ctx.supabase.from('wigs').select('slug').eq('id', input.productId).single();
        if (wigRow) {
          if (input.patch.name !== undefined) {
            await ctx.supabase
              .from('wig_translations')
              .upsert({ wig_id: input.productId, locale: 'fr', slug: wigRow.slug, name: input.patch.name }, { onConflict: 'wig_id,locale' });
          }
          if (name_en !== undefined) {
            await ctx.supabase
              .from('wig_translations')
              .upsert({ wig_id: input.productId, locale: 'en', slug: wigRow.slug, name: name_en }, { onConflict: 'wig_id,locale' });
          }
        }
      }

      return { ok: true };
    }),

  // ─── Créer un produit ────────────────────────────
  // Slug unique vérifié explicitement (message clair) + filet de sécurité sur
  // la contrainte UNIQUE en base (23505) si une création concurrente gagne
  // la course entre la vérification et l'insert.
  // ─── Assistant IA — génère la fiche produit (FR+EN) à partir des faits ──
  // Nouveau (2026-09-12, demande explicite Fresnel) : équivalent du wizard
  // IA de Sandy Stylish côté admin (Sandy est taillée bijouterie, faits et
  // prompt réécrits ici pour des perruques). Ne persiste rien : l'admin
  // relit/édite dans le wizard avant de publier via createProduct ci-dessous.
  generateProductCopy: adminProcedure
    .input(z.object({
      name: z.string().min(1).max(200),
      category: z.string().min(1).max(60),
      constructionType: z.string().min(1).max(60),
      length: z.string().max(60).optional(),
      color: z.string().max(60).optional(),
      hairType: z.string().max(60).optional(),
      priceEuros: z.number().min(1),
    }))
    .mutation(async ({ input }) => {
      try {
        return await generateProductCopy(input);
      } catch (err) {
        const message = err instanceof ProductCopyGenError ? err.message : 'Échec de la génération de la fiche produit.';
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message });
      }
    }),

  createProduct: adminProcedure
    .input(z.object({
      slug: z.string()
        .min(1).max(80)
        .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug invalide : minuscules, chiffres et tirets uniquement (ex. "lace-front-blonde").'),
      name: z.string().min(1).max(200),
      base_price: z.number().int().min(1, 'Le prix doit être supérieur à 0.'),
      category: z.string().min(1).max(60),
      description: z.string().max(2000).optional(),
      long_description: z.string().max(10000).optional(),
      meta_description: z.string().max(300).optional(),
      hair_type: z.string().max(60).optional(),
      length: z.string().max(60).optional(),
      color: z.string().max(60).optional(),
      construction_type: z.string().max(60).optional(),
      tag: z.string().max(30).optional(),
      sku: z.string().max(60).optional(),
      stock_quantity: z.number().int().min(0).default(0),
      display_order: z.number().int().default(0),
      active: z.boolean().default(true),
      featured: z.boolean().default(false),
      is_pack: z.boolean().default(false),
      // Traduction EN optionnelle (issue du wizard IA) — la ligne FR de
      // wig_translations est déjà auto-seedée par le trigger de la
      // migration 016, seule l'EN reste à la charge de l'appelant.
      translation_en: z.object({
        name: z.string().min(1).max(200),
        description: z.string().max(2000).optional(),
        long_description: z.string().max(10000).optional(),
        meta_description: z.string().max(300).optional(),
      }).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { data: existing, error: checkError } = await ctx.supabase
        .from('wigs')
        .select('id')
        .eq('slug', input.slug)
        .maybeSingle();
      if (checkError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: checkError.message });
      if (existing) {
        throw new TRPCError({ code: 'CONFLICT', message: `Le slug "${input.slug}" est déjà utilisé par un autre produit.` });
      }

      const { data, error } = await ctx.supabase
        .from('wigs')
        .insert({
          slug: input.slug,
          name: input.name,
          base_price: input.base_price,
          category: input.category,
          description: input.description ?? null,
          long_description: input.long_description ?? null,
          meta_description: input.meta_description ?? null,
          hair_type: input.hair_type ?? null,
          length: input.length ?? null,
          color: input.color ?? null,
          construction_type: input.construction_type ?? null,
          tag: input.tag ?? null,
          sku: input.sku ?? null,
          stock_quantity: input.stock_quantity,
          display_order: input.display_order,
          active: input.active,
          featured: input.featured,
          is_pack: input.is_pack,
        })
        .select()
        .single();

      if (error) {
        if (error.code === '23505') {
          throw new TRPCError({ code: 'CONFLICT', message: `Le slug "${input.slug}" est déjà utilisé par un autre produit.` });
        }
        if (error.code === '42501') {
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Écriture refusée par la base (RLS). La migration supabase/migrations/011_admin_wigs_tryon_rls.sql doit être appliquée (Dashboard Supabase → SQL Editor) avant de pouvoir créer un produit.',
          });
        }
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      }

      // Traduction EN best-effort : ne fait jamais échouer la création (déjà
      // faite, visible en FR) — mais le wizard doit savoir si elle a raté
      // (translationEnFailed) plutôt que d'afficher "Produit publié" sans
      // nuance alors que la fiche EN resterait vide (audit technique
      // 2026-09-13).
      let translationEnFailed = false;
      if (input.translation_en) {
        const { error: trError } = await ctx.supabase.from('wig_translations').upsert({
          wig_id: data.id,
          locale: 'en',
          slug: data.slug,
          name: input.translation_en.name,
          description: input.translation_en.description ?? null,
          long_description: input.translation_en.long_description ?? null,
          meta_description: input.translation_en.meta_description ?? null,
        }, { onConflict: 'wig_id,locale' });
        if (trError) {
          console.error('[admin.createProduct] échec upsert traduction EN:', trError.message);
          translationEnFailed = true;
        }
      }

      return { ...data, translationEnFailed };
    }),

  // ─── Supprimer un produit ────────────────────────
  // Ne casse jamais l'intégrité d'un historique de commande réel : si des
  // order_items référencent ce produit, on refuse (message clair, proposant
  // de désactiver plutôt). order_items.wig_id est de toute façon en
  // ON DELETE RESTRICT (migration 001) — cette vérification explicite donne
  // juste un message compréhensible avant de heurter la contrainte FK brute.
  deleteProduct: adminProcedure
    .input(z.object({ productId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { count, error: countError } = await ctx.supabase
        .from('order_items')
        .select('id', { count: 'exact', head: true })
        .eq('wig_id', input.productId);
      if (countError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: countError.message });
      if ((count ?? 0) > 0) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Ce produit a des commandes associées, désactive-le plutôt que de le supprimer.',
        });
      }

      // wig_images n'est PAS strictement nécessaire (ON DELETE CASCADE sur
      // wig_id) mais supprimé explicitement comme demandé — défensif si la
      // cascade venait à changer.
      const { error: imagesError } = await ctx.supabase.from('wig_images').delete().eq('wig_id', input.productId);
      if (imagesError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: imagesError.message });

      const { error } = await ctx.supabase.from('wigs').delete().eq('id', input.productId);
      if (error) {
        if (error.code === '23503') {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Ce produit a des commandes associées, désactive-le plutôt que de le supprimer.',
          });
        }
        if (error.code === '42501') {
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Suppression refusée par la base (RLS). La migration supabase/migrations/011_admin_wigs_tryon_rls.sql doit être appliquée (Dashboard Supabase → SQL Editor) avant de pouvoir supprimer un produit.',
          });
        }
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      }
      return { ok: true };
    }),
});
