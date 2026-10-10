/**
 * Garde-fous de coût sur le Conseiller Élodie (facture DeepSeek 2026-10) :
 * - `chat` (PUBLIC) : limite par IP PUIS plafond global journalier, AVANT tout appel DeepSeek ;
 * - message borné à 600 caractères ;
 * - `sendMessage` (connecté) : limite par utilisateur avant tout accès base / DeepSeek.
 */

const consumeRateLimit = jest.fn();
jest.mock('@/lib/rate-limit-persistent', () => ({
  consumeRateLimit: (...a: unknown[]) => consumeRateLimit(...a),
}));

const getElodieResponse = jest.fn();
jest.mock('@/server/services/elodie/elodie.service', () => {
  class ElodieError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  }
  return { getElodieResponse: (...a: unknown[]) => getElodieResponse(...a), ElodieError };
});

import { elodieRouter } from '@/server/trpc/routers/elodie';
import { createMockContext, createMockUser } from '../helpers/mock-supabase';

const req = new Request('https://example.test/api/trpc', { headers: { 'x-forwarded-for': '9.9.9.9' } });

describe('elodie.chat (public)', () => {
  beforeEach(() => {
    consumeRateLimit.mockReset();
    getElodieResponse.mockReset();
    getElodieResponse.mockResolvedValue({ content: 'Bonjour', tokens_used: 42 });
  });

  it('autorisé : limite IP puis limite globale consultées, puis DeepSeek appelé une fois', async () => {
    consumeRateLimit.mockResolvedValue({ allowed: true, persistent: true });
    const caller = elodieRouter.createCaller(createMockContext({ req }));
    const res = await caller.chat({ message: 'Quelle perruque pour un visage rond ?' });
    expect(res.content).toBe('Bonjour');
    expect(consumeRateLimit).toHaveBeenNthCalledWith(1, 'elodie-chat:9.9.9.9', 10, 3_600_000);
    expect(consumeRateLimit).toHaveBeenNthCalledWith(2, 'elodie-chat:global', 400, 86_400_000);
    expect(getElodieResponse).toHaveBeenCalledTimes(1);
  });

  it('IP au-dessus de sa limite : 429 et AUCUN appel DeepSeek, plafond global non consommé', async () => {
    consumeRateLimit.mockResolvedValueOnce({ allowed: false, persistent: true });
    const caller = elodieRouter.createCaller(createMockContext({ req }));
    await expect(caller.chat({ message: 'Bonjour' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(consumeRateLimit).toHaveBeenCalledTimes(1);
    expect(getElodieResponse).not.toHaveBeenCalled();
  });

  it('plafond global atteint (attaque distribuée) : 429 et AUCUN appel DeepSeek', async () => {
    consumeRateLimit
      .mockResolvedValueOnce({ allowed: true, persistent: true })
      .mockResolvedValueOnce({ allowed: false, persistent: true });
    const caller = elodieRouter.createCaller(createMockContext({ req }));
    await expect(caller.chat({ message: 'Bonjour' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(getElodieResponse).not.toHaveBeenCalled();
  });

  it('message de plus de 600 caractères : refusé par la validation, avant tout rate-limit ou DeepSeek', async () => {
    const caller = elodieRouter.createCaller(createMockContext({ req }));
    await expect(caller.chat({ message: 'a'.repeat(601) })).rejects.toBeDefined();
    expect(consumeRateLimit).not.toHaveBeenCalled();
    expect(getElodieResponse).not.toHaveBeenCalled();
  });
});

describe('elodie.sendMessage (connecté)', () => {
  beforeEach(() => {
    consumeRateLimit.mockReset();
    getElodieResponse.mockReset();
  });

  it('utilisateur au-dessus de sa limite : 429 avant toute écriture en base et tout appel DeepSeek', async () => {
    consumeRateLimit.mockResolvedValue({ allowed: false, persistent: true });
    const ctx = createMockContext({ user: createMockUser({ id: 'u-1' }), req });
    const caller = elodieRouter.createCaller(ctx);
    await expect(
      caller.sendMessage({ conversationId: '11111111-1111-4111-8111-111111111111', content: 'Salut' }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(consumeRateLimit).toHaveBeenCalledWith('elodie-send:u-1', 30, 3_600_000);
    expect(ctx.supabase.from).not.toHaveBeenCalled();
    expect(getElodieResponse).not.toHaveBeenCalled();
  });
});
