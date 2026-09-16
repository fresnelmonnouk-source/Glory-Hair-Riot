'use client';

/* Page Réglages — pas d'équivalent direct chez Sandy à ce stade (son
   /parametres couvre paiement/WhatsApp/légal/pixel, Phase D côté GHR).
   Ici : les feature flags (déjà en base depuis la migration 002, jamais
   exposée en admin avant) + la clé FedaPay (migration 006 — configurable
   depuis l'admin plutôt que figée dans .env.local, sur demande Fresnel).
   Vocabulaire de carte identique au reste de l'admin. */

import { useState } from 'react';
import { Check } from 'lucide-react';
import { trpc } from '@/lib/trpc/client';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { PEG_EUR_XOF } from '@/lib/money';

const FLAG_LABELS: Record<string, string> = {
  tryon: 'Essai virtuel IA',
  elodie: 'Chat Élodie IA',
  newsletter: 'Inscription newsletter',
  fidelite: 'Programme Glory Club',
  maintenance: 'Mode maintenance',
};

export default function AdminReglagesPage() {
  return (
    <div className="flex flex-col gap-10">
      <AdminPageHeader title="Réglages" sub="Interrupteurs globaux et paiement" />
      <FeatureFlagsSection />
      <BrandSettingsSection />
      <ContactSettingsSection />
      <AnalyticsSettingsSection />
      <CurrencySettingsSection />
      <PaymentSettingsSection />
      <SmtpSettingsSection />
    </div>
  );
}

function AnalyticsSettingsSection() {
  const utils = trpc.useUtils();
  const settingsQ = trpc.siteSettings.getPublic.useQuery(undefined, { staleTime: 10_000 });
  const saveM = trpc.siteSettings.saveAnalytics.useMutation({
    onSuccess: () => {
      void utils.siteSettings.getPublic.invalidate();
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    },
  });

  const [ga4, setGa4] = useState('');
  const [pixel, setPixel] = useState('');
  const [saved, setSaved] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [prevData, setPrevData] = useState(settingsQ.data);
  if (settingsQ.data !== prevData) {
    setPrevData(settingsQ.data);
    if (settingsQ.data) {
      setGa4(settingsQ.data.analytics.ga4MeasurementId ?? '');
      setPixel(settingsQ.data.analytics.metaPixelId ?? '');
    }
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    saveM.mutate(
      { ga4_measurement_id: ga4.trim(), meta_pixel_id: pixel.trim() },
      { onError: (err) => setFormError(err.message) },
    );
  }

  return (
    <section>
      <p className="eyebrow">Analytics</p>
      <p className="mt-2 max-w-xl text-sm text-muted">
        Aucun outil de mesure n&apos;était installé jusqu&apos;ici (funnel invisible). Renseignez vos
        identifiants pour activer le suivi — rien n&apos;est envoyé tant que les deux champs sont vides.
      </p>

      <form onSubmit={handleSave} className="mt-4 flex max-w-xl flex-col gap-5 rounded-lg border border-hairline bg-surface p-6">
        <div>
          <label htmlFor="ga4" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">GA4 — Measurement ID</label>
          <input
            id="ga4"
            type="text"
            value={ga4}
            onChange={(e) => setGa4(e.target.value)}
            placeholder="G-XXXXXXXXXX"
            className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
          />
        </div>
        <div>
          <label htmlFor="pixel" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Meta Pixel — ID</label>
          <input
            id="pixel"
            type="text"
            value={pixel}
            onChange={(e) => setPixel(e.target.value)}
            placeholder="1234567890123456"
            className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
          />
        </div>

        {formError && <p className="text-xs text-[color:var(--danger)]">{formError}</p>}

        <button
          type="submit"
          disabled={saveM.isPending}
          className="inline-flex w-fit items-center gap-2 self-start rounded-sm bg-accent px-6 py-3 text-sm font-medium text-on-accent transition-colors hover:bg-accent-hi disabled:opacity-60"
        >
          {saveM.isPending ? '…' : saved ? (<><Check size={16} strokeWidth={2.5} /> Enregistré</>) : 'Enregistrer'}
        </button>
      </form>
    </section>
  );
}

function BrandSettingsSection() {
  const utils = trpc.useUtils();
  const settingsQ = trpc.siteSettings.getPublic.useQuery(undefined, { staleTime: 10_000 });
  const saveM = trpc.siteSettings.saveBrand.useMutation({
    onSuccess: () => {
      void utils.siteSettings.getPublic.invalidate();
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    },
  });

  const [name, setName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [legalForm, setLegalForm] = useState('');
  const [siret, setSiret] = useState('');
  const [legalAddress, setLegalAddress] = useState('');
  const [legalContactEmail, setLegalContactEmail] = useState('');
  const [saved, setSaved] = useState(false);

  const [prevData, setPrevData] = useState(settingsQ.data);
  if (settingsQ.data !== prevData) {
    setPrevData(settingsQ.data);
    if (settingsQ.data) {
      setName(settingsQ.data.brand.name);
      setLegalName(settingsQ.data.brand.legalName ?? '');
      setLegalForm(settingsQ.data.brand.legalForm ?? '');
      setSiret(settingsQ.data.brand.siret ?? '');
      setLegalAddress(settingsQ.data.brand.legalAddress ?? '');
      setLegalContactEmail(settingsQ.data.brand.legalContactEmail ?? '');
    }
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    saveM.mutate({
      brand_name: name,
      brand_legal_name: legalName,
      brand_legal_form: legalForm,
      brand_siret: siret,
      brand_legal_address: legalAddress,
      brand_legal_contact_email: legalContactEmail,
    });
  }

  return (
    <section>
      <p className="eyebrow">Identité de marque</p>
      <p className="mt-2 max-w-xl text-sm text-muted">
        Nom affiché sur tout le site (nav, footer, e-mails). Les champs légaux servent aux mentions légales — laissez vide tant qu&apos;ils ne sont pas encore décidés, ils s&apos;afficheront comme « à compléter » plutôt que d&apos;être inventés.
      </p>

      <form onSubmit={handleSave} className="mt-4 flex max-w-xl flex-col gap-5 rounded-lg border border-hairline bg-surface p-6">
        <div>
          <label htmlFor="brand-name" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Nom de la marque</label>
          <input
            id="brand-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Glory Hair"
            className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
          />
        </div>

        <div className="grid grid-cols-1 gap-5 border-t border-hairline pt-5 sm:grid-cols-2">
          <div>
            <label htmlFor="brand-legal-name" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Raison sociale</label>
            <input
              id="brand-legal-name"
              type="text"
              value={legalName}
              onChange={(e) => setLegalName(e.target.value)}
              placeholder="Ex. RHD Empire SAS"
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>
          <div>
            <label htmlFor="brand-legal-form" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Forme juridique</label>
            <input
              id="brand-legal-form"
              type="text"
              value={legalForm}
              onChange={(e) => setLegalForm(e.target.value)}
              placeholder="Ex. SASU"
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>
          <div>
            <label htmlFor="brand-siret" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">SIRET</label>
            <input
              id="brand-siret"
              type="text"
              value={siret}
              onChange={(e) => setSiret(e.target.value)}
              placeholder="123 456 789 00012"
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>
          <div>
            <label htmlFor="brand-legal-email" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">E-mail de contact légal</label>
            <input
              id="brand-legal-email"
              type="email"
              value={legalContactEmail}
              onChange={(e) => setLegalContactEmail(e.target.value)}
              placeholder="contact@..."
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="brand-legal-address" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Adresse légale</label>
            <input
              id="brand-legal-address"
              type="text"
              value={legalAddress}
              onChange={(e) => setLegalAddress(e.target.value)}
              placeholder="Numéro, rue, code postal, ville"
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>
        </div>

        {saveM.error && (
          <p className="text-sm text-[color:var(--danger)]">{saveM.error.message}</p>
        )}

        <button
          type="submit"
          disabled={saveM.isPending}
          className="inline-flex w-fit items-center gap-2 self-start rounded-sm bg-accent px-6 py-3 text-sm font-medium text-on-accent transition-colors hover:bg-accent-hi disabled:opacity-60"
        >
          {saveM.isPending ? '…' : saved ? (<><Check size={16} strokeWidth={2.5} /> Enregistré</>) : 'Enregistrer'}
        </button>
      </form>
    </section>
  );
}

function ContactSettingsSection() {
  const utils = trpc.useUtils();
  const settingsQ = trpc.siteSettings.getPublic.useQuery(undefined, { staleTime: 10_000 });
  const saveM = trpc.siteSettings.save.useMutation({
    onSuccess: () => {
      void utils.siteSettings.getPublic.invalidate();
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    },
  });

  const [whatsapp, setWhatsapp] = useState('');
  const [saved, setSaved] = useState(false);

  const [prevData, setPrevData] = useState(settingsQ.data);
  if (settingsQ.data !== prevData) {
    setPrevData(settingsQ.data);
    if (settingsQ.data) setWhatsapp(settingsQ.data.whatsappNumber ?? '');
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    saveM.mutate({ whatsapp_number: whatsapp });
  }

  return (
    <section>
      <p className="eyebrow">Coordonnées</p>
      <p className="mt-2 max-w-xl text-sm text-muted">
        Affiché dans la carte « Nous contacter » du SAV — actuellement un numéro codé en dur (non vérifié), à remplacer par le vrai numéro WhatsApp de la boutique.
      </p>

      <form onSubmit={handleSave} className="mt-4 flex max-w-xl flex-col gap-5 rounded-lg border border-hairline bg-surface p-6">
        <div>
          <label htmlFor="whatsapp" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Numéro WhatsApp</label>
          <input
            id="whatsapp"
            type="tel"
            value={whatsapp}
            onChange={(e) => setWhatsapp(e.target.value)}
            placeholder="+33 6 12 34 56 78"
            className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
          />
        </div>

        <button
          type="submit"
          disabled={saveM.isPending}
          className="inline-flex w-fit items-center gap-2 self-start rounded-sm bg-accent px-6 py-3 text-sm font-medium text-on-accent transition-colors hover:bg-accent-hi disabled:opacity-60"
        >
          {saveM.isPending ? '…' : saved ? (<><Check size={16} strokeWidth={2.5} /> Enregistré</>) : 'Enregistrer'}
        </button>
      </form>
    </section>
  );
}

function CurrencySettingsSection() {
  const utils = trpc.useUtils();
  const settingsQ = trpc.siteSettings.getPublic.useQuery(undefined, { staleTime: 10_000 });
  const saveM = trpc.siteSettings.saveUsdRate.useMutation({
    onSuccess: () => {
      void utils.siteSettings.getPublic.invalidate();
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    },
  });

  const [xofPerUsd, setXofPerUsd] = useState('');
  const [saved, setSaved] = useState(false);

  // Champ vidé volontairement par l'admin (override effacé) : ne pas le
  // re-remplir automatiquement avec l'ancienne valeur au prochain refetch.
  const [touched, setTouched] = useState(false);
  const [prevData, setPrevData] = useState(settingsQ.data);
  if (settingsQ.data !== prevData) {
    setPrevData(settingsQ.data);
    if (settingsQ.data && !touched && settingsQ.data.usdRate.source === 'override') {
      setXofPerUsd((PEG_EUR_XOF / settingsQ.data.usdRate.rate).toFixed(2));
    }
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    saveM.mutate({ xof_per_usd: xofPerUsd });
  }

  const usdRate = settingsQ.data?.usdRate;
  // Taux auto (cron) reconverti dans la même unité intuitive "1 USD = X FCFA"
  // que le champ d'override, pour une comparaison directe.
  const autoXofPerUsd = usdRate?.autoRate ? Math.round(PEG_EUR_XOF / usdRate.autoRate) : null;
  const autoAtLabel = usdRate?.autoAt
    ? new Date(usdRate.autoAt).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : null;

  return (
    <section>
      <p className="eyebrow">Devise affichée</p>
      <p className="mt-2 max-w-xl text-sm text-muted">
        Les prix restent facturés en euros (carte) ou en francs CFA réels (mobile money) — ce réglage ne change que
        l&apos;AFFICHAGE du dollar US pour les visiteurs. Le taux automatique se met à jour chaque nuit ; laissez le
        champ vide pour le suivre plutôt que de fixer un taux manuel.
      </p>

      <form onSubmit={handleSave} className="mt-4 flex max-w-xl flex-col gap-5 rounded-lg border border-hairline bg-surface p-6">
        <div>
          <label htmlFor="usd-rate" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">
            1 dollar US (affiché) = combien de FCFA ?
          </label>
          <input
            id="usd-rate"
            type="number"
            min={1}
            step="0.01"
            value={xofPerUsd}
            onChange={(e) => { setTouched(true); setXofPerUsd(e.target.value); }}
            placeholder={autoXofPerUsd ? String(autoXofPerUsd) : '600'}
            className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
          />
        </div>

        <p className="text-xs text-faint">
          Taux automatique actuel : {autoXofPerUsd ? `1 $ ≈ ${autoXofPerUsd.toLocaleString('fr-FR')} FCFA` : 'jamais récupéré'}
          {autoAtLabel && ` (mis à jour le ${autoAtLabel})`}
          {usdRate?.source === 'default' && ' — aucun taux configuré, valeur de repli utilisée.'}
        </p>

        {saveM.error && (
          <p className="text-sm text-[color:var(--danger)]">{saveM.error.message}</p>
        )}

        <button
          type="submit"
          disabled={saveM.isPending}
          className="inline-flex w-fit items-center gap-2 self-start rounded-sm bg-accent px-6 py-3 text-sm font-medium text-on-accent transition-colors hover:bg-accent-hi disabled:opacity-60"
        >
          {saveM.isPending ? '…' : saved ? (<><Check size={16} strokeWidth={2.5} /> Enregistré</>) : 'Enregistrer'}
        </button>
      </form>
    </section>
  );
}

function FeatureFlagsSection() {
  const utils = trpc.useUtils();
  const listQ = trpc.admin.listFlags.useQuery(undefined, { staleTime: 10_000 });
  const toggleM = trpc.admin.toggleFlag.useMutation({
    onSuccess: () => { void utils.admin.listFlags.invalidate(); },
  });

  const flags = listQ.data ?? [];
  const maintenanceOn = flags.find((f) => f.key === 'maintenance')?.enabled ?? false;

  return (
    <section>
      <p className="eyebrow">Interrupteurs</p>

      {maintenanceOn && (
        <div className="mt-4 rounded-sm border border-[color:var(--danger)] bg-app px-5 py-3.5 text-sm text-[color:var(--danger)]">
          Le mode maintenance est actif : le site public redirige tous les visiteurs vers la page « en maintenance ». Seul l&apos;admin reste accessible.
        </div>
      )}

      <div className="mt-4 overflow-hidden rounded-lg border border-hairline bg-surface">
        {listQ.isLoading ? (
          <p className="px-6 py-10 text-center text-muted">Chargement…</p>
        ) : flags.length === 0 ? (
          <p className="px-6 py-10 text-center text-muted">Aucun réglage.</p>
        ) : (
          <ul className="divide-y divide-hairline">
            {flags.map((f) => {
              const isMaintenance = f.key === 'maintenance';
              return (
                <li key={f.key} className="flex items-center justify-between gap-6 px-6 py-5">
                  <div className="min-w-0">
                    <p className={`font-display text-lg ${isMaintenance ? 'text-[color:var(--danger)]' : 'text-ink'}`}>
                      {FLAG_LABELS[f.key] ?? f.key}
                    </p>
                    {f.description && <p className="mt-1 text-sm text-faint">{f.description}</p>}
                  </div>
                  <ToggleSwitch
                    checked={f.enabled}
                    disabled={toggleM.isPending}
                    danger={isMaintenance}
                    onClick={() => toggleM.mutate({ key: f.key, enabled: !f.enabled })}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function PaymentSettingsSection() {
  const utils = trpc.useUtils();
  const settingsQ = trpc.admin.getPaymentSettings.useQuery(undefined, { staleTime: 10_000 });
  const saveM = trpc.admin.savePaymentSettings.useMutation({
    onSuccess: () => {
      void utils.admin.getPaymentSettings.invalidate();
      setFedaSecretInput('');
      setStripeSecretInput('');
      setStripeWebhookInput('');
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    },
  });

  const [fedaPublicKey, setFedaPublicKey] = useState('');
  const [fedaSecretInput, setFedaSecretInput] = useState('');
  const [fedaEnvironment, setFedaEnvironment] = useState<'live' | 'sandbox'>('live');
  const [stripePublicKey, setStripePublicKey] = useState('');
  const [stripeSecretInput, setStripeSecretInput] = useState('');
  const [stripeWebhookInput, setStripeWebhookInput] = useState('');
  const [saved, setSaved] = useState(false);

  // Recopie les réglages serveur dans le formulaire local à chaque nouvelle
  // donnée de requête (chargement initial + refetch après sauvegarde).
  // Ajustement pendant le rendu (plutôt que setState() dans un effet,
  // interdit par le React Compiler) : cf.
  // https://react.dev/learn/you-might-not-need-an-effect
  // #adjusting-some-state-when-a-prop-changes
  const [prevSettingsData, setPrevSettingsData] = useState(settingsQ.data);
  if (settingsQ.data !== prevSettingsData) {
    setPrevSettingsData(settingsQ.data);
    if (settingsQ.data) {
      setFedaPublicKey(settingsQ.data.fedapay_public_key);
      setFedaEnvironment(settingsQ.data.fedapay_environment);
      setStripePublicKey(settingsQ.data.stripe_publishable_key);
    }
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    saveM.mutate({
      fedapay_public_key: fedaPublicKey,
      fedapay_secret_key: fedaSecretInput || undefined,
      fedapay_environment: fedaEnvironment,
      stripe_publishable_key: stripePublicKey,
      stripe_secret_key: stripeSecretInput || undefined,
      stripe_webhook_secret: stripeWebhookInput || undefined,
    });
  }

  return (
    <section>
      <p className="eyebrow">Paiement</p>
      <p className="mt-2 max-w-xl text-sm text-muted">
        Clés FedaPay et Stripe branchées ici plutôt que figées dans les variables d&apos;environnement : modifiables sans redéploiement. Le client choisit son mode de paiement (carte, mobile money ou à la livraison) au moment du checkout.
      </p>

      <form onSubmit={handleSave} className="mt-4 flex max-w-xl flex-col gap-8 rounded-lg border border-hairline bg-surface p-6">
        <div className="flex flex-col gap-5">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-faint">FedaPay (mobile money)</p>

          <div>
            <label htmlFor="fp-env" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Environnement</label>
            <div className="flex gap-2">
              {(['live', 'sandbox'] as const).map((env) => (
                <button
                  key={env}
                  type="button"
                  onClick={() => setFedaEnvironment(env)}
                  className={`rounded-full border px-4 py-2 text-sm transition-colors ${fedaEnvironment === env ? 'border-transparent bg-accent text-on-accent' : 'border-hairline text-muted hover:text-ink'}`}
                >
                  {env === 'live' ? 'Production' : 'Test (sandbox)'}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="fp-public" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Clé publique</label>
            <input
              id="fp-public"
              type="text"
              value={fedaPublicKey}
              onChange={(e) => setFedaPublicKey(e.target.value)}
              placeholder="pk_live_..."
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>

          <div>
            <label htmlFor="fp-secret" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">
              Clé secrète {settingsQ.data?.fedapay_secret_configured && <span className="normal-case text-faint">(déjà configurée : laisser vide pour la conserver)</span>}
            </label>
            <input
              id="fp-secret"
              type="password"
              value={fedaSecretInput}
              onChange={(e) => setFedaSecretInput(e.target.value)}
              placeholder={settingsQ.data?.fedapay_secret_configured ? '••••••••••••••••' : 'sk_live_...'}
              autoComplete="off"
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>
        </div>

        <div className="flex flex-col gap-5 border-t border-hairline pt-6">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-faint">Stripe (carte bancaire)</p>

          <div>
            <label htmlFor="sp-public" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Clé publiable</label>
            <input
              id="sp-public"
              type="text"
              value={stripePublicKey}
              onChange={(e) => setStripePublicKey(e.target.value)}
              placeholder="pk_live_... ou pk_test_..."
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>

          <div>
            <label htmlFor="sp-secret" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">
              Clé secrète {settingsQ.data?.stripe_secret_configured && <span className="normal-case text-faint">(déjà configurée : laisser vide pour la conserver)</span>}
            </label>
            <input
              id="sp-secret"
              type="password"
              value={stripeSecretInput}
              onChange={(e) => setStripeSecretInput(e.target.value)}
              placeholder={settingsQ.data?.stripe_secret_configured ? '••••••••••••••••' : 'sk_live_... ou sk_test_...'}
              autoComplete="off"
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>

          <div>
            <label htmlFor="sp-webhook" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">
              Secret webhook {settingsQ.data?.stripe_webhook_secret_configured && <span className="normal-case text-faint">(déjà configuré : laisser vide pour le conserver)</span>}
            </label>
            <input
              id="sp-webhook"
              type="password"
              value={stripeWebhookInput}
              onChange={(e) => setStripeWebhookInput(e.target.value)}
              placeholder={settingsQ.data?.stripe_webhook_secret_configured ? '••••••••••••••••' : 'whsec_...'}
              autoComplete="off"
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={saveM.isPending}
          className="inline-flex w-fit items-center gap-2 self-start rounded-sm bg-accent px-6 py-3 text-sm font-medium text-on-accent transition-colors hover:bg-accent-hi disabled:opacity-60"
        >
          {saveM.isPending ? '…' : saved ? (<><Check size={16} strokeWidth={2.5} /> Enregistré</>) : 'Enregistrer'}
        </button>
      </form>
    </section>
  );
}

function SmtpSettingsSection() {
  const utils = trpc.useUtils();
  const settingsQ = trpc.admin.getSmtpSettings.useQuery(undefined, { staleTime: 10_000 });
  const saveM = trpc.admin.saveSmtpSettings.useMutation({
    onSuccess: () => {
      void utils.admin.getSmtpSettings.invalidate();
      setPasswordInput('');
      setTokenInput('');
      setSaved(true);
      setApplyResult(null);
      setTimeout(() => setSaved(false), 2000);
    },
  });
  const applyM = trpc.admin.applySmtpToSupabaseAuth.useMutation({
    onSuccess: () => setApplyResult({ ok: true, message: 'Appliqué. Supabase Auth utilise désormais ce SMTP.' }),
    onError: (err) => setApplyResult({ ok: false, message: err.message }),
  });

  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [user, setUser] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [senderEmail, setSenderEmail] = useState('');
  const [senderName, setSenderName] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [saved, setSaved] = useState(false);
  const [applyResult, setApplyResult] = useState<{ ok: boolean; message: string } | null>(null);

  const [prevData, setPrevData] = useState(settingsQ.data);
  if (settingsQ.data !== prevData) {
    setPrevData(settingsQ.data);
    if (settingsQ.data) {
      setHost(settingsQ.data.smtp_host);
      setPort(settingsQ.data.smtp_port);
      setUser(settingsQ.data.smtp_user);
      setSenderEmail(settingsQ.data.smtp_sender_email);
      setSenderName(settingsQ.data.smtp_sender_name);
    }
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    saveM.mutate({
      smtp_host: host,
      smtp_port: port,
      smtp_user: user,
      smtp_password: passwordInput || undefined,
      smtp_sender_email: senderEmail,
      smtp_sender_name: senderName,
      supabase_access_token: tokenInput || undefined,
    });
  }

  return (
    <section>
      <p className="eyebrow">SMTP (e-mails d&apos;authentification)</p>
      <p className="mt-2 max-w-xl text-sm text-muted">
        Ne concerne PAS les e-mails de commande (déjà envoyés via Resend). Ici : les e-mails que
        Supabase envoie lui-même (confirmation d&apos;inscription, réinitialisation de mot de
        passe) — par défaut via son propre service, limité en volume. Renseignez un SMTP (Resend
        SMTP recommandé, distinct de la clé API Resend) puis cliquez « Appliquer » pour le
        brancher réellement sur votre projet Supabase.
      </p>

      <form onSubmit={handleSave} className="mt-4 flex max-w-xl flex-col gap-8 rounded-lg border border-hairline bg-surface p-6">
        <div className="flex flex-col gap-5">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-faint">Serveur SMTP</p>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="smtp-host" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Hôte</label>
              <input
                id="smtp-host"
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="smtp.resend.com"
                className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
              />
            </div>
            <div>
              <label htmlFor="smtp-port" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Port</label>
              <input
                id="smtp-port"
                type="text"
                inputMode="numeric"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder="587"
                className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="smtp-user" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Utilisateur</label>
            <input
              id="smtp-user"
              type="text"
              value={user}
              onChange={(e) => setUser(e.target.value)}
              placeholder="resend"
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>

          <div>
            <label htmlFor="smtp-password" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">
              Mot de passe {settingsQ.data?.smtp_password_configured && <span className="normal-case text-faint">(déjà configuré : laisser vide pour le conserver)</span>}
            </label>
            <input
              id="smtp-password"
              type="password"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder={settingsQ.data?.smtp_password_configured ? '••••••••••••••••' : 're_...'}
              autoComplete="off"
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="smtp-sender-email" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">E-mail d&apos;expéditeur</label>
              <input
                id="smtp-sender-email"
                type="email"
                value={senderEmail}
                onChange={(e) => setSenderEmail(e.target.value)}
                placeholder="noreply@votredomaine.com"
                className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
              />
            </div>
            <div>
              <label htmlFor="smtp-sender-name" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">Nom d&apos;expéditeur</label>
              <input
                id="smtp-sender-name"
                type="text"
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
                placeholder="RHD Empire"
                className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-hairline pt-6">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-faint">Token d&apos;accès Supabase</p>
          <p className="text-xs text-faint">
            À générer sur{' '}
            <a href="https://supabase.com/dashboard/account/tokens" target="_blank" rel="noreferrer" className="underline hover:text-ink">
              supabase.com/dashboard/account/tokens
            </a>{' '}
            (Personal Access Token). Nécessaire uniquement pour le bouton « Appliquer » ci-dessous — sans lui, les réglages restent enregistrés mais ne sont jamais transmis à Supabase.
          </p>
          <div>
            <label htmlFor="smtp-token" className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted">
              Token {settingsQ.data?.supabase_access_token_configured && <span className="normal-case text-faint">(déjà configuré : laisser vide pour le conserver)</span>}
            </label>
            <input
              id="smtp-token"
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder={settingsQ.data?.supabase_access_token_configured ? '••••••••••••••••' : 'sbp_...'}
              autoComplete="off"
              className="w-full rounded-sm border border-input bg-transparent px-4 py-3 text-sm text-ink placeholder:text-faint outline-none focus:border-[color:var(--accent-hi)]"
            />
          </div>
        </div>

        {saveM.error && (
          <p className="text-sm text-[color:var(--danger)]">{saveM.error.message}</p>
        )}

        <button
          type="submit"
          disabled={saveM.isPending}
          className="inline-flex w-fit items-center gap-2 self-start rounded-sm bg-accent px-6 py-3 text-sm font-medium text-on-accent transition-colors hover:bg-accent-hi disabled:opacity-60"
        >
          {saveM.isPending ? '…' : saved ? (<><Check size={16} strokeWidth={2.5} /> Enregistré</>) : 'Enregistrer'}
        </button>

        <div className="flex flex-col gap-3 border-t border-hairline pt-6">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-faint">Appliquer à Supabase Auth</p>
          <p className="text-xs text-faint">
            Enregistre d&apos;abord les champs ci-dessus, puis appelle réellement l&apos;API Supabase pour brancher ce SMTP sur votre projet.
          </p>
          <button
            type="button"
            onClick={() => { setApplyResult(null); applyM.mutate(); }}
            disabled={applyM.isPending}
            className="inline-flex w-fit items-center gap-2 self-start rounded-sm border border-hairline px-6 py-3 text-sm font-medium text-ink transition-colors hover:border-[color:var(--accent-hi)] disabled:opacity-60"
          >
            {applyM.isPending ? 'Application en cours…' : 'Appliquer à Supabase'}
          </button>
          {applyResult && (
            <p className={`text-sm ${applyResult.ok ? 'text-[color:var(--accent)]' : 'text-[color:var(--danger)]'}`}>
              {applyResult.message}
            </p>
          )}
        </div>
      </form>
    </section>
  );
}

function ToggleSwitch({ checked, disabled, danger, onClick }: { checked: boolean; disabled?: boolean; danger?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onClick}
      className="relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50"
      style={{ background: checked ? (danger ? 'var(--danger)' : 'var(--accent)') : 'var(--surface-alt)' }}
    >
      <span
        className="absolute top-1 h-5 w-5 rounded-full bg-[color:var(--on-accent)] transition-transform"
        style={{ transform: checked ? 'translateX(22px)' : 'translateX(4px)' }}
      />
    </button>
  );
}
