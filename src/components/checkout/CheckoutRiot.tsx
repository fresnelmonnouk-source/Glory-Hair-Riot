'use client';

/* Port structurel 1:1 de sandy-stylish/src/components/checkout/checkout-view.tsx
   (formulaire simple page — plus de stepper 3 étapes — grid 1fr/360px, aside
   sticky avec récap+CTA). Livraison (standard/express/atelier, spécifique
   GloryHairRiot) ajoutée comme un groupe de plus, stylée avec les mêmes cartes
   radio que le choix de paiement de Sandy. Paiement Stripe/FedaPay = choix
   existant GloryHairRiot ; redirection réelle vers Stripe Checkout / FedaPay
   (migration 012, plus de mock) — "Paiement à la livraison"
   (demande Fresnel) n'a rien à mocker, c'est son comportement réel. Checkout
   invité supporté (comme Sandy Stylish) : pas de garde de connexion ici, le
   formulaire prérempli email/nom si une session existe, reste éditable sinon. */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useCartStore } from '@/stores/cart.store';
import { useSession } from '@/hooks/use-session';
import { WIG_BY_ID } from '@/lib/wigs-data';
import type { Locale } from '@/i18n/config';
import type { Dictionary } from '@/i18n/dictionaries';
import { useMoneyFormatter } from '@/lib/currency-client';

const TVA_RATE = 0.20;

type ShippingMode = 'standard' | 'express' | 'atelier';
type PaymentMode = 'stripe' | 'fedapay' | 'cod';

interface Address {
  email: string;
  prenom: string;
  nom: string;
  adresse: string;
  ville: string;
  codePostal: string;
  pays: string;
  telephone: string;
}

const SHIPPING_OPTIONS: { id: ShippingMode; label: string; eta: string; price: number; note: string }[] = [
  { id: 'standard', label: 'Standard', eta: '48h', price: 0, note: 'France métropolitaine' },
  { id: 'express', label: 'Express', eta: '24h', price: 9.99, note: 'Avant 13h, livré le lendemain' },
  { id: 'atelier', label: 'Atelier Paris 9', eta: 'sur RDV', price: 0, note: 'Retrait + pose offerte (Glory Club Gold)' },
];

const PAYMENT_OPTIONS: { id: PaymentMode; title: string; desc: string }[] = [
  { id: 'stripe', title: 'Carte bancaire', desc: 'Visa · Mastercard · CB · Amex' },
  { id: 'fedapay', title: 'Mobile Money', desc: "MTN · Moov · Wave (Afrique de l'Ouest)" },
  { id: 'cod', title: 'Paiement à la livraison', desc: 'Espèces ou mobile money remis au livreur' },
];

const COUNTRIES = ['France', 'Belgique', 'Suisse', 'Luxembourg', 'Canada', "Côte d'Ivoire", 'Sénégal', 'Bénin', 'Togo', 'Maroc'];

const INPUT_CLASS =
  'w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint focus:border-[color:var(--accent-hi)] focus:outline-none';

export function CheckoutRiot({ lang, dict }: { lang: Locale; dict: Dictionary }) {
  const router = useRouter();
  const { user, profile } = useSession();
  const items = useCartStore((s) => s.items);
  const subtotal = useCartStore((s) => s.getSubtotal());
  const discountCode = useCartStore((s) => s.discountCode);
  const discountCents = useCartStore((s) => s.discountCents);
  const clearDiscount = useCartStore((s) => s.clearDiscount);
  const { money, currency } = useMoneyFormatter();

  const [address, setAddress] = useState<Address>({
    email: '', prenom: '', nom: '', adresse: '', ville: '', codePostal: '', pays: 'France', telephone: '',
  });
  const [shipping, setShipping] = useState<ShippingMode>('standard');
  const [payment, setPayment] = useState<PaymentMode>('stripe');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Idempotence (audit fiabilité 2026-09-13, migration 021) : une seule clé
  // pour toute la durée de vie de ce formulaire — un double-clic ou un
  // retry après timeout renvoie la MÊME clé, place_order renvoie alors la
  // commande déjà créée au lieu d'en créer une seconde.
  const idempotencyKey = useRef(crypto.randomUUID());

  useEffect(() => {
    if (items.length === 0) router.replace(`/${lang}/panier`);
  }, [items.length, router, lang]);

  // Checkout invité : formulaire vide par défaut. Si une session existe,
  // préremplit email/nom pour éviter de retaper une info déjà connue —
  // reste entièrement éditable, pas une contrainte. Ajustement pendant le
  // rendu (plutôt que setState() dans un effet, interdit par le React
  // Compiler) : cf. https://react.dev/learn/you-might-not-need-an-effect
  // #adjusting-some-state-when-a-prop-changes
  const [prevSessionKey, setPrevSessionKey] = useState<string | null>(null);
  const sessionKey = user ? `${user.id}:${profile?.full_name ?? ''}` : null;
  if (sessionKey !== prevSessionKey) {
    setPrevSessionKey(sessionKey);
    if (user) {
      setAddress((a) => {
        if (a.email) return a; // déjà saisi par l'utilisateur, ne pas écraser
        const [prenom = '', ...rest] = (profile?.full_name ?? '').split(' ');
        return { ...a, email: user.email ?? '', prenom, nom: rest.join(' ') };
      });
    }
  }

  const shippingPrice = SHIPPING_OPTIONS.find((s) => s.id === shipping)?.price ?? 0;
  const discountEuros = discountCents / 100;
  const total = Math.max(0, subtotal - discountEuros + shippingPrice);
  const tva = Math.round(((total * TVA_RATE) / (1 + TVA_RATE)) * 100) / 100;

  const addressValid = useMemo(() => {
    return Boolean(
      address.email.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/) &&
      address.prenom.trim() && address.nom.trim() &&
      address.adresse.trim() && address.ville.trim() &&
      address.codePostal.trim() && address.pays.trim(),
    );
  }, [address]);

  function set<K extends keyof Address>(key: K, value: Address[K]) {
    setAddress((a) => ({ ...a, [key]: value }));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting || !addressValid) return;
    setError(null);
    setSubmitting(true);
    try {
      const r = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: items.map((i) => ({
            wig_slug: i.wig_id,
            variant_id: null,
            quantity: i.quantity,
            price_at_added: i.price_at_added,
          })),
          address,
          shipping,
          payment_method: payment,
          idempotency_key: idempotencyKey.current,
          discount_code: discountCode ?? undefined,
          lang,
          display_currency: currency,
        }),
      });
      const json = await r.json();
      if (!r.ok) {
        if (r.status === 401) {
          router.push(`/${lang}/connexion?redirect=/${lang}/checkout`);
          return;
        }
        if (json.error === 'DISCOUNT_INVALID') {
          // Le code, valide au moment de l'aperçu panier, ne l'est plus au
          // checkout (expiré/épuisé entre-temps) — on nettoie l'aperçu client
          // pour laisser l'utilisateur réessayer sans état incohérent.
          clearDiscount();
        }
        setError(json.userMessage ?? 'Erreur. Réessayez.');
        setSubmitting(false);
        return;
      }
      if (json.redirectUrl) {
        // Stripe Checkout / FedaPay — redirection hébergée vers le paiement
        // réel. Le retour se fait sur /merci (succès) ou /checkout (annulé).
        window.location.href = json.redirectUrl;
        return;
      }
      router.push(`/${lang}/merci?ref=${json.ref}`);
    } catch {
      setError('Connexion impossible. Vérifiez votre réseau.');
      setSubmitting(false);
    }
  }

  if (items.length === 0) {
    return (
      <section className="mx-auto max-w-[900px] px-6 py-16">
        <h1 className="display text-4xl text-ink md:text-5xl">{dict.checkout.title}</h1>
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-[900px] px-6 py-12 md:py-16">
      <h1 className="display text-4xl text-ink md:text-5xl">{dict.checkout.title}</h1>

      <form onSubmit={onSubmit} className="mt-10 grid gap-10 md:grid-cols-[1fr_360px] md:gap-14">
        <div>
          <p className="eyebrow">{dict.checkout.contact}</p>
          <div className="mt-4">
            <input
              type="email" required value={address.email} onChange={(e) => set('email', e.target.value)}
              aria-label="Email" placeholder="votre@adresse.email" className={INPUT_CLASS} autoComplete="email"
            />
          </div>

          <p className="eyebrow mt-10">{dict.checkout.deliveryAddress}</p>
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <input required value={address.prenom} onChange={(e) => set('prenom', e.target.value)} aria-label="Prénom" placeholder="Prénom" className={INPUT_CLASS} autoComplete="given-name" />
              <input required value={address.nom} onChange={(e) => set('nom', e.target.value)} aria-label="Nom" placeholder="Nom" className={INPUT_CLASS} autoComplete="family-name" />
            </div>
            <input required value={address.adresse} onChange={(e) => set('adresse', e.target.value)} aria-label="Adresse" placeholder="N° et rue" className={INPUT_CLASS} autoComplete="street-address" />
            <div className="grid grid-cols-2 gap-3">
              <input required value={address.codePostal} onChange={(e) => set('codePostal', e.target.value)} aria-label="Code postal" placeholder="Code postal" className={INPUT_CLASS} autoComplete="postal-code" />
              <input required value={address.ville} onChange={(e) => set('ville', e.target.value)} aria-label="Ville" placeholder="Ville" className={INPUT_CLASS} autoComplete="address-level2" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <select value={address.pays} onChange={(e) => set('pays', e.target.value)} aria-label="Pays" className={INPUT_CLASS}>
                {COUNTRIES.map((c) => <option key={c} value={c} className="bg-app text-ink">{c}</option>)}
              </select>
              <input type="tel" value={address.telephone} onChange={(e) => set('telephone', e.target.value)} aria-label="Téléphone" placeholder="+33 6 12 34 56 78" className={INPUT_CLASS} autoComplete="tel" />
            </div>
          </div>

          <p className="eyebrow mt-10">{dict.checkout.delivery}</p>
          <div className="mt-4 space-y-3">
            {SHIPPING_OPTIONS.map((opt) => {
              const selected = shipping === opt.id;
              return (
                <label key={opt.id} className="flex cursor-pointer items-start gap-3 rounded-sm border px-4 py-3.5 transition-colors" style={{ borderColor: selected ? 'var(--border-accent)' : 'var(--border-card)', background: selected ? 'var(--surface)' : 'transparent' }}>
                  <input type="radio" name="shipping" value={opt.id} checked={selected} onChange={() => setShipping(opt.id)} className="sr-only" />
                  <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border" style={{ borderColor: selected ? 'var(--accent)' : 'var(--border-input)' }}>
                    {selected && <span className="h-2 w-2 rounded-full bg-accent" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="text-sm text-ink">{opt.label} · {opt.eta}</span>
                      <span className="shrink-0 text-sm text-accent tabular-nums">{opt.price === 0 ? 'Gratuite' : `+${money(Math.round(opt.price * 100))}`}</span>
                    </span>
                    <span className="mt-0.5 block text-xs text-faint">{opt.note}</span>
                  </span>
                </label>
              );
            })}
          </div>

          <p className="eyebrow mt-10">{dict.checkout.payment}</p>
          <div className="mt-4 space-y-3">
            {PAYMENT_OPTIONS.map((opt) => {
              const selected = payment === opt.id;
              return (
                <label key={opt.id} className="flex cursor-pointer items-start gap-3 rounded-sm border px-4 py-3.5 transition-colors" style={{ borderColor: selected ? 'var(--border-accent)' : 'var(--border-card)', background: selected ? 'var(--surface)' : 'transparent' }}>
                  <input type="radio" name="payment_method" value={opt.id} checked={selected} onChange={() => setPayment(opt.id)} className="sr-only" />
                  <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border" style={{ borderColor: selected ? 'var(--accent)' : 'var(--border-input)' }}>
                    {selected && <span className="h-2 w-2 rounded-full bg-accent" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm text-ink">{opt.title}</span>
                    <span className="mt-0.5 block text-xs text-faint">{opt.desc}</span>
                  </span>
                </label>
              );
            })}
          </div>

          {payment !== 'cod' && (
            <div className="mt-4 rounded-sm border border-hairline bg-surface px-4 py-3.5 text-xs leading-relaxed text-muted">
              {dict.checkout.onlinePaymentNotice}
              {/* Le checkout facture toujours en EUR (Stripe) ou XOF
                  (FedaPay) réels, jamais dans la devise affichée (audit
                  commercial 2026-09-13) — disclaimer visible avant paiement
                  plutôt qu'une surprise sur le relevé bancaire. */}
              {payment === 'stripe' && currency !== 'EUR' && (
                <p className="mt-2 font-medium text-ink">{dict.checkout.billedInEur}</p>
              )}
              {payment === 'fedapay' && currency !== 'XOF' && (
                <p className="mt-2 font-medium text-ink">{dict.checkout.billedInXof}</p>
              )}
            </div>
          )}
        </div>

        <aside className="md:sticky md:top-24 md:self-start">
          <div className="rounded-lg border border-hairline bg-app p-6">
            <ul className="space-y-3 border-b border-hairline pb-4">
              {items.map((item) => {
                const wig = WIG_BY_ID[item.wig_id];
                return (
                  <li key={item.id} className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="min-w-0 truncate text-muted">{item.quantity} × {wig?.name ?? item.name ?? 'Perruque'}</span>
                    <span className="shrink-0 text-ink tabular-nums">{money(Math.round(item.price_at_added * item.quantity * 100))}</span>
                  </li>
                );
              })}
            </ul>

            <dl className="mt-4 space-y-3 text-sm">
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-muted">{dict.cart.subtotal}</dt>
                <dd className="text-ink tabular-nums">{money(Math.round(subtotal * 100))}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-muted">{dict.cart.shipping}</dt>
                <dd className="text-ink tabular-nums">{shippingPrice === 0 ? dict.cart.free : money(Math.round(shippingPrice * 100))}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-muted">{dict.cart.vatIncluded}</dt>
                <dd className="text-ink tabular-nums">{money(Math.round(tva * 100))}</dd>
              </div>
              {discountCode && (
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-muted">{dict.cart.discount} ({discountCode})</dt>
                  <dd className="text-[color:var(--success)] tabular-nums">−{money(Math.round(discountEuros * 100))}</dd>
                </div>
              )}
            </dl>

            <div className="mt-4 flex items-baseline justify-between gap-4 border-t border-hairline pt-4">
              <span className="text-lg text-ink">{dict.cart.total}</span>
              <span className="text-lg text-accent tabular-nums">{money(Math.round(total * 100))}</span>
            </div>

            <button
              type="submit"
              disabled={submitting || !addressValid}
              className="mt-4 flex w-full items-center justify-center rounded-sm bg-accent px-6 py-3.5 text-sm font-medium text-on-accent transition-colors hover:bg-accent-hi disabled:opacity-60"
            >
              {submitting ? dict.checkout.processing : `${dict.checkout.confirm} · ${money(Math.round(total * 100))}`}
            </button>

            {error && <p className="mt-3 text-center text-xs text-danger">{error}</p>}

            <Link href={`/${lang}/panier`} className="mt-4 block text-center text-sm text-muted underline-offset-4 transition-colors hover:text-ink hover:underline">
              {dict.checkout.editCart}
            </Link>
          </div>
        </aside>
      </form>
    </section>
  );
}
