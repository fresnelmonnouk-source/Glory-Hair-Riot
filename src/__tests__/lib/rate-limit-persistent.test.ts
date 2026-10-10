/**
 * Rate-limit persistant : le verdict vient du RPC `consume_rate_limit` (compteur
 * partagé en base) ; si le RPC est indisponible, repli sur le compteur mémoire
 * (jamais pire qu'avant la migration 026), et l'erreur est loguée.
 */

const rpc = jest.fn();
jest.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: jest.fn(async () => ({ rpc })),
}));

import { consumeRateLimit } from '@/lib/rate-limit-persistent';

describe('consumeRateLimit', () => {
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    rpc.mockReset();
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errorSpy.mockRestore());

  it('autorise quand le RPC répond true, et lui passe clé / plafond / fenêtre en secondes', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    const r = await consumeRateLimit('elodie-chat:1.2.3.4', 10, 3_600_000);
    expect(r).toEqual({ allowed: true, persistent: true });
    expect(rpc).toHaveBeenCalledWith('consume_rate_limit', {
      p_key: 'elodie-chat:1.2.3.4',
      p_max: 10,
      p_window_seconds: 3600,
    });
  });

  it('refuse quand le RPC répond false (compteur persistant dépassé)', async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await consumeRateLimit('k-denied', 10, 60_000)).toEqual({ allowed: false, persistent: true });
  });

  it('RPC en erreur (migration absente) : repli mémoire, erreur loguée, jamais de crash', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'function consume_rate_limit does not exist' } });
    const r = await consumeRateLimit('k-fallback', 2, 60_000);
    expect(r).toEqual({ allowed: true, persistent: false });
    expect(errorSpy).toHaveBeenCalled();
  });

  it('repli mémoire : la limite est quand même appliquée (3e appel refusé pour max=2)', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    const a = await consumeRateLimit('k-fallback-limit', 2, 60_000);
    const b = await consumeRateLimit('k-fallback-limit', 2, 60_000);
    const c = await consumeRateLimit('k-fallback-limit', 2, 60_000);
    expect([a.allowed, b.allowed, c.allowed]).toEqual([true, true, false]);
  });

  it('réponse non booléenne du RPC : traitée comme une panne (repli), pas comme un feu vert', async () => {
    rpc.mockResolvedValue({ data: 'oops', error: null });
    const r = await consumeRateLimit('k-weird', 1, 60_000);
    expect(r.persistent).toBe(false);
  });
});
