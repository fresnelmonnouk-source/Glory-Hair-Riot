/**
 * Tests du middleware `proxy.ts` — gating admin, gating locale [lang],
 * redirections /admin/* non-connecté → /admin/connexion.
 *
 * Aucun helper de test middleware n'existait dans ce repo avant ce fichier
 * (seul src/__tests__/helpers/mock-supabase.ts existe, taillé pour le
 * contexte tRPC). `proxy.ts` construit lui-même son client Supabase via
 * `createServerClient` de `@supabase/ssr` — on mocke ce module pour
 * contrôler `auth.getUser()` et les lectures `feature_flags`/`users`, et on
 * utilise de vraies instances `NextRequest`/`NextResponse` (Next 16, Node ≥
 * 18 fournit les classes Request/Response natives dont elles héritent —
 * vérifié : fonctionnent directement sous Jest testEnvironment 'node', sans
 * simulation supplémentaire).
 */

import { NextRequest } from 'next/server';

jest.mock('@supabase/ssr', () => ({
  createServerClient: jest.fn(),
}));

import { createServerClient } from '@supabase/ssr';
import { proxy } from '@/proxy';

type MockUser = { id: string } | null;

function buildSupabaseMock(opts: { user?: MockUser; role?: string | null; maintenanceEnabled?: boolean }) {
  const from = jest.fn((table: string) => {
    if (table === 'feature_flags') {
      return {
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            maybeSingle: jest.fn().mockResolvedValue({
              data: { enabled: !!opts.maintenanceEnabled },
              error: null,
            }),
          }),
        }),
      };
    }
    if (table === 'users') {
      return {
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            maybeSingle: jest.fn().mockResolvedValue({
              data: opts.role ? { role: opts.role } : null,
              error: null,
            }),
          }),
        }),
      };
    }
    throw new Error(`Table Supabase inattendue dans le test proxy: ${table}`);
  });

  return {
    from,
    auth: {
      getUser: jest.fn().mockResolvedValue({ data: { user: opts.user ?? null }, error: null }),
    },
  };
}

function mockSupabaseFor(opts: { user?: MockUser; role?: string | null; maintenanceEnabled?: boolean }) {
  (createServerClient as jest.Mock).mockReturnValue(buildSupabaseMock(opts));
}

function req(path: string) {
  return new NextRequest(`https://rhdempire.com${path}`);
}

// NODE_ENV est typé `readonly` par Next.js (augmentation de NodeJS.ProcessEnv)
// — cast local nécessaire pour le faire varier dans ces deux tests précis.
function setNodeEnv(value: string) {
  (process.env as Record<string, string>).NODE_ENV = value;
}

describe('proxy (middleware)', () => {
  const ORIGINAL_ENV = process.env.NODE_ENV;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key';
  });

  afterEach(() => {
    setNodeEnv(ORIGINAL_ENV ?? 'test');
  });

  describe('racine et locale', () => {
    it('redirige "/" vers la locale par défaut', async () => {
      mockSupabaseFor({ user: null });
      const res = await proxy(req('/'));
      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toBe('https://rhdempire.com/fr');
    });
  });

  describe('/compte (protégé, sous [lang])', () => {
    it('visiteur anonyme sur /fr/compte → redirige vers /fr/connexion avec ?redirect=', async () => {
      mockSupabaseFor({ user: null });
      const res = await proxy(req('/fr/compte'));
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location')!);
      expect(location.pathname).toBe('/fr/connexion');
      expect(location.searchParams.get('redirect')).toBe('/fr/compte');
    });

    it('visiteur anonyme sur /en/compte → redirige vers /en/connexion (locale respectée)', async () => {
      mockSupabaseFor({ user: null });
      const res = await proxy(req('/en/compte'));
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location')!);
      expect(location.pathname).toBe('/en/connexion');
      expect(location.searchParams.get('redirect')).toBe('/en/compte');
    });

    it('customer connecté sur /fr/compte → laisse passer (pas de redirection)', async () => {
      mockSupabaseFor({ user: { id: 'u1' }, role: 'customer' });
      const res = await proxy(req('/fr/compte'));
      expect(res.headers.get('location')).toBeNull();
    });
  });

  describe('/admin/* (hors segment de langue)', () => {
    it('visiteur anonyme sur /admin/produits → redirige vers /admin/connexion avec ?redirect=', async () => {
      mockSupabaseFor({ user: null });
      const res = await proxy(req('/admin/produits'));
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location')!);
      expect(location.pathname).toBe('/admin/connexion');
      expect(location.searchParams.get('redirect')).toBe('/admin/produits');
    });

    it('customer connecté (non-admin) sur /admin/produits → redirige vers /compte, pas /admin', async () => {
      mockSupabaseFor({ user: { id: 'u1' }, role: 'customer' });
      const res = await proxy(req('/admin/produits'));
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location')!);
      expect(location.pathname).toBe('/fr/compte');
    });

    it('admin connecté sur /admin/produits → laisse passer (pas de redirection)', async () => {
      mockSupabaseFor({ user: { id: 'admin-1' }, role: 'admin' });
      const res = await proxy(req('/admin/produits'));
      expect(res.headers.get('location')).toBeNull();
    });

    it('/admin/connexion reste accessible sans être connecté (point d\'entrée public)', async () => {
      mockSupabaseFor({ user: null });
      const res = await proxy(req('/admin/connexion'));
      expect(res.headers.get('location')).toBeNull();
    });

    it('admin déjà connecté sur /admin/connexion → redirigé directement vers /admin', async () => {
      mockSupabaseFor({ user: { id: 'admin-1' }, role: 'admin' });
      const res = await proxy(req('/admin/connexion'));
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location')!);
      expect(location.pathname).toBe('/admin');
    });

    it('customer connecté sur /admin/connexion → redirigé vers /compte (pas dans le back-office)', async () => {
      mockSupabaseFor({ user: { id: 'u1' }, role: 'customer' });
      const res = await proxy(req('/admin/connexion'));
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location')!);
      expect(location.pathname).toBe('/fr/compte');
    });
  });

  describe('pages d\'auth client (/[lang]/connexion, etc.)', () => {
    it('visiteur anonyme sur /fr/connexion → laisse passer (page cible)', async () => {
      mockSupabaseFor({ user: null });
      const res = await proxy(req('/fr/connexion'));
      expect(res.headers.get('location')).toBeNull();
    });

    it('customer déjà connecté sur /fr/connexion → redirigé vers /fr/compte', async () => {
      mockSupabaseFor({ user: { id: 'u1' }, role: 'customer' });
      const res = await proxy(req('/fr/connexion'));
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location')!);
      expect(location.pathname).toBe('/fr/compte');
    });

    it('admin déjà connecté sur /fr/connexion → redirigé vers /admin (pas /compte)', async () => {
      mockSupabaseFor({ user: { id: 'admin-1' }, role: 'admin' });
      const res = await proxy(req('/fr/connexion'));
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location')!);
      expect(location.pathname).toBe('/admin');
    });
  });

  describe('mode maintenance', () => {
    it('flag maintenance actif → une route boutique normale est redirigée vers /maintenance', async () => {
      mockSupabaseFor({ user: null, maintenanceEnabled: true });
      const res = await proxy(req('/fr/boutique'));
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location')!);
      expect(location.pathname).toBe('/maintenance');
    });

    it('flag maintenance actif → /admin reste exempté (accessible pour désactiver le mode)', async () => {
      mockSupabaseFor({ user: { id: 'admin-1' }, role: 'admin', maintenanceEnabled: true });
      const res = await proxy(req('/admin'));
      expect(res.headers.get('location')).toBeNull();
    });

    it('flag maintenance actif → /fr/connexion reste exempté (nécessaire pour atteindre /admin)', async () => {
      mockSupabaseFor({ user: null, maintenanceEnabled: true });
      const res = await proxy(req('/fr/connexion'));
      expect(res.headers.get('location')).toBeNull();
    });
  });

  describe('bypass preview (dev uniquement)', () => {
    it('NODE_ENV=development + ?preview=1 → contourne toute vérification auth sur /admin', async () => {
      setNodeEnv('development');
      mockSupabaseFor({ user: null });

      const res = await proxy(req('/admin/produits?preview=1'));

      expect(res.headers.get('location')).toBeNull();
    });

    it('le bypass preview est ignoré en dehors de development (ex: production)', async () => {
      setNodeEnv('production');
      mockSupabaseFor({ user: null });

      const res = await proxy(req('/admin/produits?preview=1'));

      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location')!);
      expect(location.pathname).toBe('/admin/connexion');
    });
  });
});
