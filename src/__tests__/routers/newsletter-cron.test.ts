/**
 * /api/cron/newsletter : sans abonné actif, AUCUN appel DeepSeek et aucun
 * brouillon (avant : un appel payant + un brouillon chaque lundi pour une liste vide).
 */

const generateNewsletterDraft = jest.fn();
const sendNewsletterToActiveSubscribers = jest.fn();
jest.mock('@/server/services/newsletter/newsletter-gen', () => ({
  generateNewsletterDraft: (...a: unknown[]) => generateNewsletterDraft(...a),
  sendNewsletterToActiveSubscribers: (...a: unknown[]) => sendNewsletterToActiveSubscribers(...a),
  NewsletterGenError: class NewsletterGenError extends Error {},
}));

let subscribersCount: number | null = 0;
let subscribersError: { message: string } | null = null;
const insertSpy = jest.fn();
jest.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: jest.fn(async () => ({
    from: (table: string) => {
      if (table === 'newsletter_subscribers') {
        return {
          select: () => ({
            is: () => Promise.resolve({ count: subscribersCount, error: subscribersError }),
          }),
        };
      }
      if (table === 'newsletters') {
        return {
          insert: (...a: unknown[]) => {
            insertSpy(...a);
            return { select: () => ({ single: () => Promise.resolve({ data: { id: 'n1' }, error: null }) }) };
          },
        };
      }
      // feature_flags
      return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { enabled: false }, error: null }) }) }) };
    },
  })),
}));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/cron/newsletter/route';

const authed = () => new NextRequest('https://example.test/api/cron/newsletter', { headers: { authorization: 'Bearer s3cret' } });

describe('GET /api/cron/newsletter', () => {
  beforeEach(() => {
    process.env.CRON_SECRET = 's3cret';
    generateNewsletterDraft.mockReset();
    sendNewsletterToActiveSubscribers.mockReset();
    insertSpy.mockReset();
    subscribersCount = 0;
    subscribersError = null;
    generateNewsletterDraft.mockResolvedValue({ subject: 'S', html_body: '<p>x</p>' });
  });

  it('401 sans le bon secret (inchangé)', async () => {
    const res = await GET(new NextRequest('https://example.test/api/cron/newsletter'));
    expect(res.status).toBe(401);
    expect(generateNewsletterDraft).not.toHaveBeenCalled();
  });

  it('0 abonné actif : ignoré, pas de DeepSeek, pas de brouillon', async () => {
    const res = await GET(authed());
    expect(await res.json()).toEqual({ ok: true, skipped: 'NO_ACTIVE_SUBSCRIBERS' });
    expect(generateNewsletterDraft).not.toHaveBeenCalled();
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('au moins 1 abonné actif : génère et enregistre le brouillon comme avant (sans envoi, flag à false)', async () => {
    subscribersCount = 3;
    const res = await GET(authed());
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, status: 'draft', autoSend: false });
    expect(generateNewsletterDraft).toHaveBeenCalledTimes(1);
    expect(sendNewsletterToActiveSubscribers).not.toHaveBeenCalled();
  });

  it('comptage en erreur : comportement d\'avant conservé (on génère)', async () => {
    subscribersCount = null;
    subscribersError = { message: 'boom' };
    await GET(authed());
    expect(generateNewsletterDraft).toHaveBeenCalledTimes(1);
  });
});
