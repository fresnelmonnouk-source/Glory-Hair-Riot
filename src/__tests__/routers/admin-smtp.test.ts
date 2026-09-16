/**
 * adminRouter.getSmtpSettings / saveSmtpSettings / applySmtpToSupabaseAuth
 * (src/server/trpc/routers/admin/smtp.ts).
 *
 * Vérifie : (1) protection adminProcedure comme tout le reste de l'admin,
 * (2) les secrets (mot de passe SMTP, token Supabase) ne sont jamais
 * renvoyés en clair par getSmtpSettings, (3) applySmtpToSupabaseAuth
 * bloque proprement (BAD_REQUEST, pas d'appel réseau) quand des réglages
 * obligatoires manquent, et remonte le message d'erreur RÉEL renvoyé par
 * l'API Supabase plutôt que de l'avaler.
 */

import { adminRouter } from '@/server/trpc/routers/admin';
import { createMockContext, createMockUser } from '../helpers/mock-supabase';

describe('adminRouter.getSmtpSettings / saveSmtpSettings — protection adminProcedure', () => {
  it('refuse un appel non authentifié (UNAUTHORIZED)', async () => {
    const ctx = createMockContext({ user: null });
    const caller = adminRouter.createCaller(ctx);

    await expect(caller.getSmtpSettings()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('refuse un compte connecté non-admin (FORBIDDEN)', async () => {
    const user = createMockUser();
    const ctx = createMockContext({ user });
    (ctx.supabase.from as jest.Mock).mockReturnValue({
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          single: jest.fn().mockResolvedValue({ data: { role: 'customer' }, error: null }),
        }),
      }),
    });

    const caller = adminRouter.createCaller(ctx);
    await expect(caller.getSmtpSettings()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('ne renvoie jamais le mot de passe SMTP ni le token en clair, seulement "configuré ou non"', async () => {
    const user = createMockUser();
    const ctx = createMockContext({ user });
    (ctx.supabase.from as jest.Mock).mockImplementation((table: string) => {
      if (table === 'users') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'settings') {
        return {
          select: jest.fn().mockReturnValue({
            in: jest.fn().mockResolvedValue({
              data: [
                { key: 'smtp_host', value: 'smtp.resend.com' },
                { key: 'smtp_port', value: '587' },
                { key: 'smtp_user', value: 'resend' },
                { key: 'smtp_password', value: 'super-secret-password' },
                { key: 'smtp_sender_email', value: 'noreply@rhdempire.com' },
                { key: 'smtp_sender_name', value: 'RHD Empire' },
                { key: 'supabase_access_token', value: 'sbp_super_secret_token' },
              ],
              error: null,
            }),
          }),
        };
      }
      throw new Error(`Table inattendue: ${table}`);
    });

    const caller = adminRouter.createCaller(ctx);
    const result = await caller.getSmtpSettings();

    expect(result.smtp_host).toBe('smtp.resend.com');
    expect(result.smtp_password_configured).toBe(true);
    expect(result.supabase_access_token_configured).toBe(true);
    expect(JSON.stringify(result)).not.toContain('super-secret-password');
    expect(JSON.stringify(result)).not.toContain('sbp_super_secret_token');
  });
});

describe('adminRouter.applySmtpToSupabaseAuth', () => {
  const originalFetch = global.fetch;
  const originalEnv = process.env.NEXT_PUBLIC_SUPABASE_URL;

  afterEach(() => {
    global.fetch = originalFetch;
    process.env.NEXT_PUBLIC_SUPABASE_URL = originalEnv;
    jest.restoreAllMocks();
  });

  it("refuse (BAD_REQUEST) sans appeler l'API Supabase quand des réglages obligatoires manquent", async () => {
    const user = createMockUser();
    const ctx = createMockContext({ user });
    (ctx.supabase.from as jest.Mock).mockImplementation((table: string) => {
      if (table === 'users') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'settings') {
        return {
          select: jest.fn().mockReturnValue({
            in: jest.fn().mockResolvedValue({ data: [], error: null }),
          }),
        };
      }
      throw new Error(`Table inattendue: ${table}`);
    });

    const fetchSpy = jest.fn();
    global.fetch = fetchSpy as unknown as typeof fetch;

    const caller = adminRouter.createCaller(ctx);
    await expect(caller.applySmtpToSupabaseAuth()).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("remonte le message d'erreur RÉEL de l'API Supabase (jamais avalé)", async () => {
    const user = createMockUser();
    const ctx = createMockContext({ user });
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://abcdefghij.supabase.co';
    (ctx.supabase.from as jest.Mock).mockImplementation((table: string) => {
      if (table === 'users') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'settings') {
        return {
          select: jest.fn().mockReturnValue({
            in: jest.fn().mockResolvedValue({
              data: [
                { key: 'smtp_host', value: 'smtp.resend.com' },
                { key: 'smtp_port', value: '587' },
                { key: 'smtp_user', value: 'resend' },
                { key: 'smtp_password', value: 'super-secret-password' },
                { key: 'smtp_sender_email', value: 'noreply@rhdempire.com' },
                { key: 'smtp_sender_name', value: 'RHD Empire' },
                { key: 'supabase_access_token', value: 'sbp_bad_token' },
              ],
              error: null,
            }),
          }),
        };
      }
      throw new Error(`Table inattendue: ${table}`);
    });

    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      json: async () => ({ message: 'Invalid access token format' }),
    }) as unknown as typeof fetch;

    const caller = adminRouter.createCaller(ctx);
    await expect(caller.applySmtpToSupabaseAuth()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('Invalid access token format'),
    });
  });

  it("appelle PATCH /v1/projects/{ref}/config/auth avec les champs réels de l'API (smtp_pass, smtp_admin_email) et réussit", async () => {
    const user = createMockUser();
    const ctx = createMockContext({ user });
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://abcdefghij.supabase.co';
    (ctx.supabase.from as jest.Mock).mockImplementation((table: string) => {
      if (table === 'users') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'settings') {
        return {
          select: jest.fn().mockReturnValue({
            in: jest.fn().mockResolvedValue({
              data: [
                { key: 'smtp_host', value: 'smtp.resend.com' },
                { key: 'smtp_port', value: '587' },
                { key: 'smtp_user', value: 'resend' },
                { key: 'smtp_password', value: 'super-secret-password' },
                { key: 'smtp_sender_email', value: 'noreply@rhdempire.com' },
                { key: 'smtp_sender_name', value: 'RHD Empire' },
                { key: 'supabase_access_token', value: 'sbp_good_token' },
              ],
              error: null,
            }),
          }),
        };
      }
      throw new Error(`Table inattendue: ${table}`);
    });

    const fetchSpy = jest.fn().mockResolvedValue({ ok: true, status: 200, statusText: 'OK', json: async () => ({}) });
    global.fetch = fetchSpy as unknown as typeof fetch;

    const caller = adminRouter.createCaller(ctx);
    const result = await caller.applySmtpToSupabaseAuth();

    expect(result).toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://api.supabase.com/v1/projects/abcdefghij/config/auth');
    expect(init.method).toBe('PATCH');
    expect(init.headers.Authorization).toBe('Bearer sbp_good_token');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      smtp_host: 'smtp.resend.com',
      smtp_port: '587',
      smtp_user: 'resend',
      smtp_pass: 'super-secret-password',
      smtp_admin_email: 'noreply@rhdempire.com',
      smtp_sender_name: 'RHD Empire',
    });
  });
});
