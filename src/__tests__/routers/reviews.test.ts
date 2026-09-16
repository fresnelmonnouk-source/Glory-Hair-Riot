/**
 * Défense en profondeur applicative pour `reviewsRouter.create` — complète
 * (ne remplace pas) le verrou RLS `reviews_own_insert` posé/réparé par les
 * migrations 019/022 (`status` doit être 'pending', `verified_purchase` ne
 * peut être true que sur commande livrée réelle).
 *
 * Ici on vérifie que la couche applicative (avant même la RLS) n'accepte
 * jamais status/verified_purchase venant du client : l'input Zod ne les
 * expose pas, et l'INSERT envoyé à Supabase les calcule toujours
 * lui-même. Voir aussi src/__tests__/security/rls-migrations.test.ts pour
 * le verrou côté SQL — les deux couches sont indépendantes par design
 * (defense in depth), donc testées séparément.
 */

import { reviewsRouter } from '@/server/trpc/routers/reviews';
import { createMockContext, createMockUser } from '../helpers/mock-supabase';

const WIG_ID = 'b1111111-1111-4111-8111-111111111111';

function mockReviewFlow(opts: { hasDeliveredOrder: boolean }) {
  const insertSpy = jest.fn().mockReturnValue({
    select: jest.fn().mockReturnValue({
      single: jest.fn().mockResolvedValue({
        data: { id: 'r1', rating: 5, title: null, body: 'Superbe qualité, très naturelle.', status: 'pending', verified_purchase: opts.hasDeliveredOrder, created_at: '2026-01-01T00:00:00Z' },
        error: null,
      }),
    }),
  });

  const from = jest.fn((table: string) => {
    if (table === 'wigs') {
      return {
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              single: jest.fn().mockResolvedValue({ data: { id: WIG_ID }, error: null }),
            }),
          }),
        }),
      };
    }
    if (table === 'reviews') {
      return {
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
            }),
          }),
        }),
        insert: insertSpy,
      };
    }
    if (table === 'order_items') {
      return {
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                order: jest.fn().mockReturnValue({
                  limit: jest.fn().mockReturnValue({
                    maybeSingle: jest.fn().mockResolvedValue({
                      data: opts.hasDeliveredOrder ? { order_id: 'o1' } : null,
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        }),
      };
    }
    throw new Error(`Table inattendue: ${table}`);
  });

  return { from, insertSpy };
}

describe('reviewsRouter.create — defense in depth (complément RLS)', () => {
  it("insère toujours status='pending', jamais 'published', même si l'entrée était falsifiée en amont", async () => {
    const user = createMockUser();
    const ctx = createMockContext({ user });
    const { from, insertSpy } = mockReviewFlow({ hasDeliveredOrder: false });
    (ctx.supabase.from as jest.Mock).mockImplementation(from);

    const caller = reviewsRouter.createCaller(ctx);
    await caller.create({ slug: 'velours', rating: 5, body: 'Superbe qualité, très naturelle.' });

    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending' })
    );
  });

  it("verified_purchase=false quand aucune commande livrée réelle n'existe (pas d'auto-déclaration possible)", async () => {
    const user = createMockUser();
    const ctx = createMockContext({ user });
    const { from, insertSpy } = mockReviewFlow({ hasDeliveredOrder: false });
    (ctx.supabase.from as jest.Mock).mockImplementation(from);

    const caller = reviewsRouter.createCaller(ctx);
    await caller.create({ slug: 'velours', rating: 4, body: 'Très satisfaite de cet achat.' });

    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ verified_purchase: false })
    );
  });

  it('verified_purchase=true uniquement si une commande livrée réelle du client contient ce produit', async () => {
    const user = createMockUser();
    const ctx = createMockContext({ user });
    const { from, insertSpy } = mockReviewFlow({ hasDeliveredOrder: true });
    (ctx.supabase.from as jest.Mock).mockImplementation(from);

    const caller = reviewsRouter.createCaller(ctx);
    await caller.create({ slug: 'velours', rating: 5, body: 'Achat vérifié, je recommande vivement.' });

    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ verified_purchase: true, order_id: 'o1' })
    );
  });

  it('un payload falsifié avec status/verified_purchase injectés est ignoré (zod .object() par défaut ne les propage pas au resolver)', async () => {
    const user = createMockUser();
    const ctx = createMockContext({ user });
    const { from, insertSpy } = mockReviewFlow({ hasDeliveredOrder: false });
    (ctx.supabase.from as jest.Mock).mockImplementation(from);

    const caller = reviewsRouter.createCaller(ctx);
    // Champs hors schéma injectés via un cast : simule un client malveillant
    // qui poserait directement status/verified_purchase dans le payload
    // JSON-RPC (le SDK tRPC typé ne le permettrait jamais, mais rien
    // n'empêche un appel HTTP brut de le tenter).
    const maliciousInput = {
      slug: 'velours',
      rating: 5,
      body: 'Superbe qualité, très naturelle.',
      status: 'published',
      verified_purchase: true,
    } as unknown as Parameters<typeof caller.create>[0];
    await caller.create(maliciousInput);

    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending', verified_purchase: false })
    );
  });
});
