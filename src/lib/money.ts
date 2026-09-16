/* Multi-devise (Phase 3, plan i18n/rebrand). Depuis le 2026-09-15 (décision
   Fresnel), le checkout facture réellement dans la devise affichée : Stripe
   accepte EUR/USD/XOF (repli EUR si le compte ne supporte pas la devise
   demandée), FedaPay reste toujours XOF (sa seule devise, indépendant de
   l'affichage). Voir `toChargeAmount()` plus bas et
   src/app/api/checkout/route.ts.

   Toutes les valeurs internes de l'app (wigs.base_price, orders.total_cents,
   etc.) restent en CENTIMES D'EURO — cette fonction ne fait QUE l'affichage.

   Fichier volontairement 100% pur (aucun accès Supabase/next/headers) —
   importable aussi bien côté client (admin, composants panier/produit) que
   serveur. `getUsdRate()` (lecture DB) vit dans src/lib/settings/service.ts
   avec les autres lectures de `settings`, jamais ici (même piège que
   dictionaries.ts/client.ts en Phase 1a : un import server-only ferait
   planter le bundle client). */

// Peg officiel EUR/XOF (Banque centrale européenne, fixe depuis 1999,
// franc CFA arrimé à l'euro) — jamais un taux de marché, une vraie constante.
export const PEG_EUR_XOF = 655.957;

// Repli si aucun taux USD n'a jamais été récupéré (ni override admin, ni cron
// jamais exécuté) — évite un affichage cassé/à 0$, mis à jour au besoin.
export const DEFAULT_USD_PER_EUR = 1.08;

export type Currency = 'EUR' | 'XOF' | 'USD';

export interface UsdRateInfo {
  rate: number;
  source: 'override' | 'auto' | 'default';
  autoRate: number | null;
  autoAt: string | null;
}

/** Convertit un montant en centimes d'euro vers le nombre entier de francs CFA (XOF n'a pas de sous-unité). */
export function eurCentsToXof(amountEurCents: number): number {
  return Math.round((amountEurCents / 100) * PEG_EUR_XOF);
}

/** Convertit un montant en centimes d'euro vers l'unité mineure de la devise
    cible (centimes pour EUR/USD, francs entiers pour XOF) — même calcul que
    formatMoney(), pour que le montant réellement facturé corresponde
    exactement à ce qui a été affiché (décision Fresnel 2026-09-15 : ne plus
    facturer en EUR/XOF fixe quelle que soit la devise choisie). */
export function toChargeAmount(amountEurCents: number, currency: Currency, usdRate: number): number {
  if (currency === 'EUR') return amountEurCents;
  if (currency === 'XOF') return eurCentsToXof(amountEurCents);
  return Math.round(amountEurCents * usdRate); // USD — reste en "centimes" (amountEurCents déjà ×100)
}

/** Formatte un montant (en centimes d'euro) dans la devise d'affichage demandée. Jamais utilisé pour calculer un montant à débiter réellement. */
export function formatMoney(amountEurCents: number, currency: Currency, usdRate: number): string {
  const amountEur = amountEurCents / 100;
  if (currency === 'EUR') {
    return `${amountEur.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
  }
  if (currency === 'XOF') {
    return `${eurCentsToXof(amountEurCents).toLocaleString('fr-FR')} FCFA`;
  }
  // USD
  const amountUsd = amountEur * usdRate;
  return `${amountUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
}

/** Formatte un montant DÉJÀ dans l'unité mineure de `currency` (orders.charged_amount —
    centimes pour EUR/USD, francs entiers pour XOF, cf. migration 023) — contrairement à
    formatMoney() ci-dessus qui part de centimes d'euro et convertit. Aucun taux ici : le
    montant a déjà été converti au moment du checkout (src/app/api/checkout/route.ts),
    jamais recalculé après coup (le taux USD/XOF a pu bouger depuis). Utilisé par la
    facture PDF pour afficher le montant réellement réglé. */
export function formatChargedAmount(amount: number, currency: Currency): string {
  if (currency === 'XOF') {
    return `${amount.toLocaleString('fr-FR')} FCFA`;
  }
  const locale = currency === 'USD' ? 'en-US' : 'fr-FR';
  const symbol = currency === 'USD' ? '$' : '€';
  return `${(amount / 100).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${symbol}`;
}
