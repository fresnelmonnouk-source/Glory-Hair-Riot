/**
 * tRPC router admin.payments — réglages FedaPay / Stripe (migration 006).
 *
 * Distinct de siteSettingsRouter (../site-settings.ts) : ce routeur gère les
 * clés API secrètes, jamais renvoyées en clair (seulement "configuré ou
 * non"), contrairement aux réglages publics (marque, WhatsApp, analytics).
 */

import { z } from 'zod';
import { router, adminProcedure } from '../../init';
import { TRPCError } from '@trpc/server';

export const adminPaymentsRouter = router({
  // ─── Réglages paiement (clé FedaPay, migration 006) ──
  // Le secret n'est JAMAIS renvoyé en clair — seulement s'il est configuré
  // ou non. Le vrai appel API FedaPay (checkout) lit la valeur via
  // src/lib/settings/service.ts en service_role, pas via cette query.
  getPaymentSettings: adminProcedure.query(async ({ ctx }) => {
    const { data, error } = await ctx.supabase
      .from('settings')
      .select('key, value')
      .in('key', [
        'fedapay_public_key', 'fedapay_secret_key', 'fedapay_environment',
        'stripe_publishable_key', 'stripe_secret_key', 'stripe_webhook_secret',
      ]);

    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
    const map = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
    return {
      fedapay_public_key: map.fedapay_public_key ?? '',
      fedapay_environment: (map.fedapay_environment === 'sandbox' ? 'sandbox' : 'live') as 'live' | 'sandbox',
      fedapay_secret_configured: !!map.fedapay_secret_key,
      stripe_publishable_key: map.stripe_publishable_key ?? '',
      stripe_secret_configured: !!map.stripe_secret_key,
      stripe_webhook_secret_configured: !!map.stripe_webhook_secret,
    };
  }),

  savePaymentSettings: adminProcedure
    .input(z.object({
      fedapay_public_key: z.string().optional(),
      fedapay_secret_key: z.string().optional(), // vide/absent = on garde l'existant
      fedapay_environment: z.enum(['live', 'sandbox']).optional(),
      stripe_publishable_key: z.string().optional(),
      stripe_secret_key: z.string().optional(), // vide/absent = on garde l'existant
      stripe_webhook_secret: z.string().optional(), // idem
    }))
    .mutation(async ({ ctx, input }) => {
      const now = new Date().toISOString();
      const rows: { key: string; value: string; updated_at: string; updated_by: string }[] = [];
      if (input.fedapay_public_key !== undefined) {
        rows.push({ key: 'fedapay_public_key', value: input.fedapay_public_key, updated_at: now, updated_by: ctx.user.id });
      }
      if (input.fedapay_secret_key) {
        rows.push({ key: 'fedapay_secret_key', value: input.fedapay_secret_key, updated_at: now, updated_by: ctx.user.id });
      }
      if (input.fedapay_environment !== undefined) {
        rows.push({ key: 'fedapay_environment', value: input.fedapay_environment, updated_at: now, updated_by: ctx.user.id });
      }
      if (input.stripe_publishable_key !== undefined) {
        rows.push({ key: 'stripe_publishable_key', value: input.stripe_publishable_key, updated_at: now, updated_by: ctx.user.id });
      }
      if (input.stripe_secret_key) {
        rows.push({ key: 'stripe_secret_key', value: input.stripe_secret_key, updated_at: now, updated_by: ctx.user.id });
      }
      if (input.stripe_webhook_secret) {
        rows.push({ key: 'stripe_webhook_secret', value: input.stripe_webhook_secret, updated_at: now, updated_by: ctx.user.id });
      }
      if (rows.length === 0) return { ok: true };

      const { error } = await ctx.supabase.from('settings').upsert(rows, { onConflict: 'key' });
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      return { ok: true };
    }),
});
