/**
 * Tests du service `generateProductCopy` (wizard IA fiche produit, admin).
 *
 * Portée volontairement centrée sur le risque connu et documenté dans ce
 * projet (mémoire "troncature max_tokens") : le LLM peut renvoyer un JSON
 * tronqué/invalide/incomplet, et ce module doit alors lever une erreur
 * `ProductCopyGenError` claire plutôt que de planter en silence ou de
 * renvoyer des données à moitié remplies à l'admin.
 *
 * `@/lib/settings/service` et le client DeepSeek sont mockés : ce sont des
 * tests unitaires sur la logique de parsing/validation, pas des tests
 * d'intégration réseau (cf. checklist Nadia : jamais de vrai appel réseau
 * dans un test unitaire).
 */

jest.mock('@/lib/settings/service', () => ({
  getBrandSettings: jest.fn().mockResolvedValue({
    name: 'RHD Empire',
    legalName: null,
    legalForm: null,
    siret: null,
    legalAddress: null,
    legalContactEmail: null,
  }),
}));

const mockCreate = jest.fn();

jest.mock('@/server/services/ai/deepseek-client', () => {
  const actual = jest.requireActual('@/server/services/ai/deepseek-client');
  return {
    ...actual,
    hasDeepseekApiKey: jest.fn().mockReturnValue(true),
    getDeepseekClient: jest.fn(() => ({
      chat: { completions: { create: mockCreate } },
    })),
  };
});

import { generateProductCopy, type ProductFacts } from '@/server/services/products/product-copy-gen';
import { hasDeepseekApiKey } from '@/server/services/ai/deepseek-client';

const FACTS: ProductFacts = {
  name: 'Perruque Velours',
  category: 'lisse',
  constructionType: 'lace front HD',
  length: '50cm',
  color: 'noir naturel',
  hairType: '100% cheveux humains',
  priceEuros: 289,
};

const VALID_COPY = {
  description_fr: 'Une perruque élégante et légère, au tombé naturel.',
  long_description_fr: 'x'.repeat(160),
  meta_description_fr: 'Perruque lace front premium.',
  name_en: 'Velvet Wig',
  description_en: 'An elegant, lightweight wig with a natural fall.',
  long_description_en: 'y'.repeat(160),
  meta_description_en: 'Premium lace front wig.',
};

function mockDeepseekContent(content: string) {
  mockCreate.mockResolvedValue({
    choices: [{ message: { content } }],
  });
}

describe('generateProductCopy', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (hasDeepseekApiKey as jest.Mock).mockReturnValue(true);
  });

  it('refuse de générer si DEEPSEEK_API_KEY est absente (MISSING_KEY)', async () => {
    (hasDeepseekApiKey as jest.Mock).mockReturnValue(false);

    await expect(generateProductCopy(FACTS)).rejects.toMatchObject({
      code: 'MISSING_KEY',
    });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('retourne la fiche produit quand DeepSeek renvoie un JSON valide et complet', async () => {
    mockDeepseekContent(JSON.stringify(VALID_COPY));

    const result = await generateProductCopy(FACTS);

    expect(result).toEqual(VALID_COPY);
  });

  it('accepte un JSON entouré de texte parasite (préambule/postambule)', async () => {
    mockDeepseekContent(`Voici le JSON demandé :\n${JSON.stringify(VALID_COPY)}\nFin.`);

    const result = await generateProductCopy(FACTS);

    expect(result).toEqual(VALID_COPY);
  });

  it('rejette une réponse vide avec PROVIDER_ERROR', async () => {
    mockDeepseekContent('');

    await expect(generateProductCopy(FACTS)).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
    });
  });

  it('rejette un JSON tronqué en plein milieu (max_tokens atteint, aucune accolade fermante) avec PARSE_ERROR', async () => {
    // Cas réel : max_tokens coupe la génération avant la fin de l'objet —
    // aucune accolade fermante n'existe dans la sortie brute.
    const truncated = JSON.stringify(VALID_COPY).slice(0, 80);
    mockDeepseekContent(truncated);

    await expect(generateProductCopy(FACTS)).rejects.toMatchObject({
      code: 'PARSE_ERROR',
    });
    await expect(generateProductCopy(FACTS)).rejects.toThrow(/troncature/i);
  });

  it('rejette un JSON malformé (accolades présentes mais structure invalide) avec PARSE_ERROR', async () => {
    // extractJsonBraces trouve bien un bloc { ... } (première/dernière
    // accolade présentes), mais son contenu n'est pas un JSON valide
    // (guillemets non échappés) : doit échouer à JSON.parse, pas passer au
    // travers.
    mockDeepseekContent('{"description_fr": "Une valeur avec "guillemets" cassés"}');

    await expect(generateProductCopy(FACTS)).rejects.toMatchObject({
      code: 'PARSE_ERROR',
    });
    await expect(generateProductCopy(FACTS)).rejects.toThrow(/JSON invalide/i);
  });

  it('rejette un JSON valide mais incomplet (clé requise manquante) avec PARSE_ERROR', async () => {
    const { long_description_en, ...incomplete } = VALID_COPY;
    void long_description_en;
    mockDeepseekContent(JSON.stringify(incomplete));

    await expect(generateProductCopy(FACTS)).rejects.toMatchObject({
      code: 'PARSE_ERROR',
    });
    await expect(generateProductCopy(FACTS)).rejects.toThrow(/incomplet/i);
  });

  it('rejette un JSON valide avec un champ vide (violation du schéma zod)', async () => {
    mockDeepseekContent(JSON.stringify({ ...VALID_COPY, description_fr: '' }));

    await expect(generateProductCopy(FACTS)).rejects.toMatchObject({
      code: 'PARSE_ERROR',
    });
  });

  it('classe une erreur HTTP 429 DeepSeek en RATE_LIMIT (propagée à l\'appelant)', async () => {
    mockCreate.mockRejectedValue({ status: 429, message: 'Too Many Requests' });

    await expect(generateProductCopy(FACTS)).rejects.toMatchObject({
      code: 'RATE_LIMIT',
    });
  });

  it('classe une erreur HTTP 401 DeepSeek en INVALID_KEY (propagée à l\'appelant)', async () => {
    mockCreate.mockRejectedValue({ status: 401, message: 'Unauthorized' });

    await expect(generateProductCopy(FACTS)).rejects.toMatchObject({
      code: 'INVALID_KEY',
    });
  });
});
