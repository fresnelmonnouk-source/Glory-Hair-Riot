/**
 * tRPC router admin.articles — magazine, génération d'articles par IA
 * (migration 007).
 *
 * Texte : DeepSeek (JSON forcé). Couverture : Gemini, best-effort — un
 * échec image ne bloque JAMAIS la création de l'article (brouillon sans
 * cover_image_url, régénérable/publiable depuis /admin/contenu).
 */

import { z } from 'zod';
import { router, adminProcedure } from '../../init';
import { TRPCError } from '@trpc/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  generateArticleText,
  generateArticleCoverImage,
  uploadArticleCover,
  deleteArticleCoverImage,
  ArticleGenError,
} from '@/server/services/articles/article-gen';

/** Kebab-case ASCII, sans accents — pour dériver le slug d'un article depuis son titre. */
function slugifyTitle(title: string): string {
  const base = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // retire les diacritiques
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return base || 'article';
}

/** Ajoute un suffixe numérique (-2, -3, ...) tant que le slug existe déjà en base. */
async function uniqueArticleSlug(supabase: SupabaseClient, baseSlug: string): Promise<string> {
  let candidate = baseSlug;
  let n = 2;
  // Borné en pratique par le nombre d'articles réellement en collision — pas de garde-fou
  // de boucle car chaque itération avance strictement (n++) et finit par trouver un slug libre.
  for (;;) {
    const { data } = await supabase.from('articles').select('id').eq('slug', candidate).maybeSingle();
    if (!data) return candidate;
    candidate = `${baseSlug}-${n}`;
    n += 1;
  }
}

export const adminArticlesRouter = router({
  generateArticle: adminProcedure
    .input(z.object({
      subject: z.string().min(3).max(300),
      tag: z.string().max(60).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      let text;
      try {
        text = await generateArticleText(input.subject, input.tag);
      } catch (err) {
        if (err instanceof ArticleGenError) {
          throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: err.message });
        }
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Échec de la génération du texte de l\'article.' });
      }

      const baseSlug = slugifyTitle(text.title);
      const slug = await uniqueArticleSlug(ctx.supabase, baseSlug);

      // Couverture best-effort : jamais d'exception qui ferait échouer toute la génération.
      let coverUrl: string | null = null;
      try {
        const image = await generateArticleCoverImage(text.image_prompt);
        if (image) {
          coverUrl = await uploadArticleCover(image.buffer, image.mimeType, slug);
        }
      } catch (err) {
        console.warn('[admin.generateArticle] couverture IA échouée, article créé sans image :', err);
      }

      const { data, error } = await ctx.supabase
        .from('articles')
        .insert({
          slug,
          title: text.title,
          excerpt: text.excerpt,
          content: text.content,
          cover_image_url: coverUrl,
          tag: input.tag ?? text.tag ?? null,
          status: 'draft',
          created_by: ctx.user.id,
        })
        .select()
        .single();

      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      return data;
    }),

  // ─── Liste des articles (brouillons + publiés), paginée ─────────
  listArticles: adminProcedure
    .input(z.object({
      status: z.enum(['all', 'draft', 'published']).default('all'),
      limit: z.number().min(1).max(100).default(20),
      offset: z.number().min(0).default(0),
    }))
    .query(async ({ ctx, input }) => {
      let q = ctx.supabase
        .from('articles')
        .select('id, slug, title, excerpt, tag, status, cover_image_url, published_at, created_at, updated_at', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(input.offset, input.offset + input.limit - 1);

      if (input.status !== 'all') {
        q = q.eq('status', input.status);
      }

      const { data, count, error } = await q;
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });

      return { items: data ?? [], total: count ?? 0 };
    }),

  // ─── Publier / dépublier un article ──────────────────────────────
  publishArticle: adminProcedure
    .input(z.object({ articleId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { error } = await ctx.supabase
        .from('articles')
        .update({ status: 'published', published_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', input.articleId);
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      return { ok: true };
    }),

  unpublishArticle: adminProcedure
    .input(z.object({ articleId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { error } = await ctx.supabase
        .from('articles')
        .update({ status: 'draft', published_at: null, updated_at: new Date().toISOString() })
        .eq('id', input.articleId);
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      return { ok: true };
    }),

  // ─── Supprimer un article ─────────────────────────────────────────
  // Cleanup de l'image Storage en best-effort (fire-and-forget) : un échec
  // laisse un fichier orphelin dans le bucket, non bloquant, documenté.
  deleteArticle: adminProcedure
    .input(z.object({ articleId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { data: existing } = await ctx.supabase
        .from('articles')
        .select('cover_image_url')
        .eq('id', input.articleId)
        .maybeSingle();

      const { error } = await ctx.supabase.from('articles').delete().eq('id', input.articleId);
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });

      if (existing?.cover_image_url) {
        deleteArticleCoverImage(existing.cover_image_url).catch((err) => {
          console.warn('[admin.deleteArticle] nettoyage image Storage échoué (fichier orphelin) :', err);
        });
      }

      return { ok: true };
    }),
});
