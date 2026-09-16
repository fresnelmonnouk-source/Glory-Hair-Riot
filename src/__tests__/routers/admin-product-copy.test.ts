/**
 * Protection d'accès du wizard IA fiche produit
 * (`adminRouter.generateProductCopy`, src/server/trpc/routers/admin.ts).
 *
 * Ne teste PAS ici la génération elle-même (voir
 * src/__tests__/services/product-copy-gen.test.ts pour le parsing/
 * troncature JSON) : seulement que l'endpoint est bien réservé aux comptes
 * `role='admin'` via `adminProcedure`, comme documenté en tête de
 * admin.ts. Même pattern que orders.test.ts / auth.test.ts (mock Supabase +
 * createMockContext).
 */

import { adminRouter } from '@/server/trpc/routers/admin';
import { createMockContext, createMockUser } from '../helpers/mock-supabase';
import { TRPCError } from '@trpc/server';

jest.mock('@/server/services/products/product-copy-gen', () => ({
  generateProductCopy: jest.fn(),
  ProductCopyGenError: class ProductCopyGenError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

const VALID_INPUT = {
  name: 'Perruque Velours',
  category: 'lisse',
  constructionType: 'lace front HD',
  priceEuros: 289,
};

describe('adminRouter.generateProductCopy — protection adminProcedure', () => {
  it('refuse un appel non authentifié (UNAUTHORIZED)', async () => {
    const ctx = createMockContext({ user: null });
    const caller = adminRouter.createCaller(ctx);

    await expect(caller.generateProductCopy(VALID_INPUT)).rejects.toThrow(TRPCError);
    await expect(caller.generateProductCopy(VALID_INPUT)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });

  it('refuse un compte connecté non-admin (FORBIDDEN), sans jamais appeler le service IA', async () => {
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

    await expect(caller.generateProductCopy(VALID_INPUT)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    const { generateProductCopy } = jest.requireMock('@/server/services/products/product-copy-gen');
    expect(generateProductCopy).not.toHaveBeenCalled();
  });

  it('autorise un compte admin et transmet les faits produit au service', async () => {
    const user = createMockUser();
    const ctx = createMockContext({ user });

    (ctx.supabase.from as jest.Mock).mockReturnValue({
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
        }),
      }),
    });

    const { generateProductCopy } = jest.requireMock('@/server/services/products/product-copy-gen');
    (generateProductCopy as jest.Mock).mockResolvedValue({
      description_fr: 'ok',
      long_description_fr: 'ok'.repeat(20),
      meta_description_fr: 'ok',
      name_en: 'ok',
      description_en: 'ok',
      long_description_en: 'ok'.repeat(20),
      meta_description_en: 'ok',
    });

    const caller = adminRouter.createCaller(ctx);
    const result = await caller.generateProductCopy(VALID_INPUT);

    expect(generateProductCopy).toHaveBeenCalledWith(VALID_INPUT);
    expect(result.description_fr).toBe('ok');
  });

  it('traduit une erreur du service IA en TRPCError INTERNAL_SERVER_ERROR (jamais une 500 brute)', async () => {
    const user = createMockUser();
    const ctx = createMockContext({ user });

    (ctx.supabase.from as jest.Mock).mockReturnValue({
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
        }),
      }),
    });

    const { generateProductCopy, ProductCopyGenError } = jest.requireMock('@/server/services/products/product-copy-gen');
    (generateProductCopy as jest.Mock).mockRejectedValue(new ProductCopyGenError('PARSE_ERROR', 'JSON DeepSeek incomplet'));

    const caller = adminRouter.createCaller(ctx);

    await expect(caller.generateProductCopy(VALID_INPUT)).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'JSON DeepSeek incomplet',
    });
  });
});
