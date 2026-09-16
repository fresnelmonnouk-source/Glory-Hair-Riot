/**
 * tRPC router admin.smtp — SMTP personnalisé pour les e-mails d'AUTHENTIFICATION
 * Supabase (confirmation d'inscription, réinitialisation de mot de passe).
 *
 * Distinct de l'API Resend déjà utilisée pour les e-mails transactionnels de
 * l'app (commandes, etc.) : ici on configure le service d'e-mail INTERNE à
 * Supabase Auth (GoTrue), qui par défaut utilise l'expéditeur limité de
 * Supabase (quota bas, souvent en spam). Une fois appliqué via la Management
 * API, Supabase Auth envoie confirmation/récupération de mot de passe via ce
 * SMTP (Resend SMTP recommandé) au lieu de son service par défaut.
 *
 * Comme adminPaymentsRouter (payments.ts) : les secrets (mot de passe SMTP,
 * Personal Access Token Supabase) ne sont JAMAIS renvoyés en clair au
 * client — seulement "configuré ou non".
 *
 * ─── Source du contrat d'API (vérifiée avant d'écrire ce fichier, pas
 * devinée) ───
 * Le spec OpenAPI officiel a été récupéré directement depuis
 * https://api.supabase.com/api/v1-json (celui que sert la page
 * https://api.supabase.com/api/v1, source de vérité machine-readable, plus
 * fiable qu'un résumé de doc) le 2026-09-16. Il confirme :
 *
 *   PATCH https://api.supabase.com/v1/projects/{ref}/config/auth
 *   Authorization: Bearer <Personal Access Token> (schéma "bearer"/JWT)
 *
 * Champs SMTP réels du schéma de requête/réponse (tous `nullable`) :
 *   - smtp_host            string
 *   - smtp_port            string   ← ATTENTION : une chaîne, pas un nombre
 *   - smtp_user            string
 *   - smtp_pass            string   ← PAS "smtp_password" côté API Supabase
 *   - smtp_admin_email     string (format email) ← c'est le champ
 *       "expéditeur" réel ; "smtp_sender_email" n'existe PAS dans l'API,
 *       seulement dans notre table `settings` interne (mappé ci-dessous)
 *   - smtp_sender_name     string
 *   - smtp_max_frequency   integer (limite d'envoi — hors scope demandé,
 *       jamais envoyé ici pour ne pas écraser une valeur déjà réglée)
 *
 * Aucun champ booléen "smtp_enabled" n'existe dans le schéma : Supabase Auth
 * bascule sur le SMTP personnalisé dès que smtp_host (etc.) est renseigné —
 * confirmé par l'absence totale d'un tel champ dans le schéma GET comme PATCH.
 */

import { z } from 'zod';
import { router, adminProcedure } from '../../init';
import { TRPCError } from '@trpc/server';

// Clés internes table `settings` — distinctes des noms de champs réels de la
// Management API (mappage explicite dans applySmtpToSupabaseAuth ci-dessous).
const SETTINGS_KEYS = [
  'smtp_host',
  'smtp_port',
  'smtp_user',
  'smtp_password',
  'smtp_sender_email',
  'smtp_sender_name',
  'supabase_access_token',
] as const;

export const adminSmtpRouter = router({
  // Le mot de passe SMTP et le token Supabase ne sont JAMAIS renvoyés en
  // clair — seulement s'ils sont configurés ou non (même traitement que
  // fedapay_secret_key / stripe_secret_key dans payments.ts).
  getSmtpSettings: adminProcedure.query(async ({ ctx }) => {
    const { data, error } = await ctx.supabase
      .from('settings')
      .select('key, value')
      .in('key', SETTINGS_KEYS);

    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
    const map = Object.fromEntries((data ?? []).map((r) => [r.key, r.value as string]));
    return {
      smtp_host: map.smtp_host ?? '',
      smtp_port: map.smtp_port ?? '',
      smtp_user: map.smtp_user ?? '',
      smtp_password_configured: !!map.smtp_password,
      smtp_sender_email: map.smtp_sender_email ?? '',
      smtp_sender_name: map.smtp_sender_name ?? '',
      supabase_access_token_configured: !!map.supabase_access_token,
    };
  }),

  saveSmtpSettings: adminProcedure
    .input(z.object({
      smtp_host: z.string().optional(),
      smtp_port: z.string().optional(),
      smtp_user: z.string().optional(),
      smtp_password: z.string().optional(), // vide/absent = on garde l'existant
      smtp_sender_email: z.string().optional(),
      smtp_sender_name: z.string().optional(),
      supabase_access_token: z.string().optional(), // idem
    }))
    .mutation(async ({ ctx, input }) => {
      const now = new Date().toISOString();
      const rows: { key: string; value: string; updated_at: string; updated_by: string }[] = [];
      if (input.smtp_host !== undefined) {
        rows.push({ key: 'smtp_host', value: input.smtp_host, updated_at: now, updated_by: ctx.user.id });
      }
      if (input.smtp_port !== undefined) {
        rows.push({ key: 'smtp_port', value: input.smtp_port, updated_at: now, updated_by: ctx.user.id });
      }
      if (input.smtp_user !== undefined) {
        rows.push({ key: 'smtp_user', value: input.smtp_user, updated_at: now, updated_by: ctx.user.id });
      }
      if (input.smtp_password) {
        rows.push({ key: 'smtp_password', value: input.smtp_password, updated_at: now, updated_by: ctx.user.id });
      }
      if (input.smtp_sender_email !== undefined) {
        rows.push({ key: 'smtp_sender_email', value: input.smtp_sender_email, updated_at: now, updated_by: ctx.user.id });
      }
      if (input.smtp_sender_name !== undefined) {
        rows.push({ key: 'smtp_sender_name', value: input.smtp_sender_name, updated_at: now, updated_by: ctx.user.id });
      }
      if (input.supabase_access_token) {
        rows.push({ key: 'supabase_access_token', value: input.supabase_access_token, updated_at: now, updated_by: ctx.user.id });
      }
      if (rows.length === 0) return { ok: true };

      const { error } = await ctx.supabase.from('settings').upsert(rows, { onConflict: 'key' });
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });
      return { ok: true };
    }),

  // Lit les réglages stockés + le Personal Access Token, dérive la référence
  // de projet depuis NEXT_PUBLIC_SUPABASE_URL (https://<ref>.supabase.co) et
  // appelle réellement la Management API pour appliquer le SMTP à
  // Supabase Auth. Ne journalise JAMAIS le mot de passe SMTP ni le token
  // (aucun console.* dans cette procédure, y compris sur erreur) et ne
  // ravale jamais l'erreur réelle de l'API — elle est remontée telle quelle
  // au client admin.
  applySmtpToSupabaseAuth: adminProcedure.mutation(async ({ ctx }) => {
    const { data, error } = await ctx.supabase
      .from('settings')
      .select('key, value')
      .in('key', SETTINGS_KEYS);
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message });

    const map = Object.fromEntries((data ?? []).map((r) => [r.key, r.value as string]));
    const missing: string[] = [];
    if (!map.smtp_host) missing.push('hôte SMTP');
    if (!map.smtp_port) missing.push('port SMTP');
    if (!map.smtp_user) missing.push('utilisateur SMTP');
    if (!map.smtp_password) missing.push('mot de passe SMTP');
    if (!map.smtp_sender_email) missing.push("e-mail d'expéditeur");
    if (!map.supabase_access_token) missing.push("token d'accès Supabase");
    if (missing.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Réglages manquants avant d'appliquer : ${missing.join(', ')}. Enregistrez-les d'abord ci-dessus.`,
      });
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (!supabaseUrl) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'NEXT_PUBLIC_SUPABASE_URL non configurée côté serveur.' });
    }

    let projectRef: string;
    try {
      // Pattern déjà utilisé ailleurs dans ce projet pour dériver la
      // référence de projet : https://<ref>.supabase.co → <ref>.
      projectRef = new URL(supabaseUrl).hostname.split('.')[0] ?? '';
    } catch {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'NEXT_PUBLIC_SUPABASE_URL invalide, impossible d\'en dériver la référence de projet.' });
    }
    if (!projectRef) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Impossible de dériver la référence du projet Supabase depuis NEXT_PUBLIC_SUPABASE_URL.' });
    }

    let response: Response;
    try {
      response = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/config/auth`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${map.supabase_access_token}`,
        },
        body: JSON.stringify({
          smtp_host: map.smtp_host,
          smtp_port: map.smtp_port,
          smtp_user: map.smtp_user,
          smtp_pass: map.smtp_password,
          smtp_admin_email: map.smtp_sender_email,
          smtp_sender_name: map.smtp_sender_name || undefined,
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur réseau inconnue';
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: `Impossible de joindre l'API Supabase Management : ${msg}` });
    }

    if (!response.ok) {
      let detail = response.statusText;
      try {
        const body: unknown = await response.json();
        const b = body as { message?: string; error?: string } | null;
        detail = b?.message || b?.error || JSON.stringify(body);
      } catch {
        // Corps non-JSON : on garde statusText.
      }
      throw new TRPCError({
        code: response.status === 401 || response.status === 403 ? 'FORBIDDEN' : 'BAD_REQUEST',
        message: `L'API Supabase Management a refusé la configuration (HTTP ${response.status}) : ${detail}`,
      });
    }

    return { ok: true };
  }),
});
