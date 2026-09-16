/**
 * tRPC router admin.newsletter — historique + génération/envoi manuels
 * (migration 008).
 *
 * Le CRON hebdomadaire (src/app/api/cron/newsletter/route.ts) utilise le
 * même service (generateNewsletterDraft / sendNewsletterToActiveSubscribers)
 * — ces procédures couvrent la génération/l'envoi À LA DEMANDE depuis
 * /admin/newsletter, indépendamment du planning CRON.
 */

import { z } from 'zod';
import { router, adminProcedure } from '../../init';
import { TRPCError } from '@trpc/server';
import {
  generateNewsletterDraft,
  sendNewsletterToActiveSubscribers,
  NewsletterGenError,
} from '@/server/services/newsletter/newsletter-gen';

export const adminNewsletterRouter = router({
  listNewsletters: adminProcedure
    .input(z.object({
      limit: z.number().min(1).max(100).default(20),
      offset: z.number().min(0).default(0),
    }))
    .query(async ({ ctx, input }) => {
      const { data, count, error } = await ctx.supabase
        .from('newsletters')
        .select('id, subject, status, recipients_count, sent_at, created_at, created_by', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(input.offset, input.offset + input.limit - 1);

      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      return { items: data ?? [], total: count ?? 0 };
    }),

  // ─── Génère un brouillon à la demande (hors CRON) ────────────────
  generateNewsletterDraft: adminProcedure.mutation(async ({ ctx }) => {
    let draft;
    try {
      draft = await generateNewsletterDraft();
    } catch (err) {
      const message = err instanceof NewsletterGenError ? err.message : 'Échec de la génération de la newsletter.';
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message });
    }

    const { data, error } = await ctx.supabase
      .from('newsletters')
      .insert({
        subject: draft.subject,
        html_body: draft.html_body,
        status: 'draft',
        created_by: ctx.user.id,
      })
      .select('id, subject, status, recipients_count, sent_at, created_at, created_by')
      .single();

    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
    return data;
  }),

  // ─── Envoie manuellement un brouillon existant à tous les abonnés actifs ──
  sendNewsletter: adminProcedure
    .input(z.object({ newsletterId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { data: nl, error: fetchError } = await ctx.supabase
        .from('newsletters')
        .select('id, subject, html_body, status')
        .eq('id', input.newsletterId)
        .single();

      if (fetchError || !nl) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Newsletter introuvable.' });
      }
      if (nl.status === 'sent') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cette newsletter a déjà été envoyée.' });
      }

      try {
        const { recipientsCount } = await sendNewsletterToActiveSubscribers(ctx.supabase, nl.subject, nl.html_body);

        const { error: updateError } = await ctx.supabase
          .from('newsletters')
          .update({ status: 'sent', sent_at: new Date().toISOString(), recipients_count: recipientsCount })
          .eq('id', input.newsletterId);

        if (updateError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: updateError.message });

        return { ok: true, recipientsCount };
      } catch (err) {
        // Envoi (ou mise à jour du statut sent) échoué : marque 'failed' plutôt
        // que de laisser le brouillon dans un état ambigu.
        await ctx.supabase.from('newsletters').update({ status: 'failed' }).eq('id', input.newsletterId);
        if (err instanceof TRPCError) throw err;
        const message = err instanceof Error ? err.message : 'Échec de l\'envoi de la newsletter.';
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message });
      }
    }),
});
