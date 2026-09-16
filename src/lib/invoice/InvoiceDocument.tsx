import { Document, Page, View, Text, StyleSheet } from '@react-pdf/renderer';
import { formatChargedAmount, type Currency } from '@/lib/money';
import type { BrandSettings } from '@/lib/settings/service';

/* Document facture PDF — rendu serveur uniquement (route /api/invoice/[orderId]),
   jamais importé côté client (pas de 'use client', pas de hook React). Reste en
   français uniquement, comme les e-mails transactionnels (order-confirmation.ts,
   commentaire : "les e-mails restent en français pour l'instant, décision
   explicite du plan i18n") — un document comptable n'est pas une surface produit
   traduite pour l'instant, décision cohérente avec le reste des documents
   générés pour une commande.

   Aucune valeur légale inventée : les champs d'identité de `brand` (legalName/
   legalForm/siret/legalAddress/legalContactEmail) affichent "à compléter"
   quand ils sont vides — même pattern EXACT que LegalField
   (src/components/legal/LegalShell.tsx) utilisé par mentions-légales/CGV,
   reproduit ici en texte brut puisque react-pdf n'a pas de JSX partageable
   avec les pages HTML (primitives <Text>/<View> distinctes de <p>/<span>). */

const styles = StyleSheet.create({
  page: { padding: 40, fontSize: 10, fontFamily: 'Helvetica', color: '#1a1a1a' },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 24 },
  brandName: { fontSize: 18, fontFamily: 'Helvetica-Bold' },
  legalBlock: { marginTop: 4, fontSize: 8, color: '#555555', maxWidth: 220 },
  legalBlockItalic: { fontStyle: 'italic', color: '#888888' },
  titleBlock: { alignItems: 'flex-end' },
  title: { fontSize: 16, fontFamily: 'Helvetica-Bold' },
  meta: { marginTop: 4, fontSize: 9, color: '#555555' },
  addressesRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 20, marginBottom: 20 },
  addressBlock: { maxWidth: 250 },
  sectionLabel: { fontSize: 8, fontFamily: 'Helvetica-Bold', color: '#888888', marginBottom: 4, textTransform: 'uppercase', letterSpacing: 0.5 },
  addressLine: { fontSize: 10, lineHeight: 1.4 },
  table: { marginTop: 10, borderTop: '1pt solid #dddddd' },
  tableHeaderRow: { flexDirection: 'row', borderBottom: '1pt solid #333333', paddingVertical: 6 },
  tableRow: { flexDirection: 'row', borderBottom: '0.5pt solid #eeeeee', paddingVertical: 6 },
  colName: { flex: 3 },
  colQty: { flex: 1, textAlign: 'right' },
  colUnit: { flex: 1.3, textAlign: 'right' },
  colTotal: { flex: 1.3, textAlign: 'right' },
  tableHeaderText: { fontSize: 8, fontFamily: 'Helvetica-Bold', color: '#888888', textTransform: 'uppercase' },
  totalsBlock: { marginTop: 14, alignItems: 'flex-end' },
  totalsRow: { flexDirection: 'row', width: 220, justifyContent: 'space-between', paddingVertical: 2 },
  totalsLabel: { color: '#555555' },
  totalsRowFinal: { flexDirection: 'row', width: 220, justifyContent: 'space-between', paddingTop: 6, marginTop: 4, borderTop: '1pt solid #333333' },
  totalsFinalLabel: { fontFamily: 'Helvetica-Bold' },
  totalsFinalValue: { fontFamily: 'Helvetica-Bold', fontSize: 12 },
  chargedRow: { flexDirection: 'row', width: 220, justifyContent: 'space-between', paddingTop: 8, marginTop: 8 },
  paymentBlock: { marginTop: 24, fontSize: 9, color: '#555555' },
  footer: { position: 'absolute', bottom: 32, left: 40, right: 40, fontSize: 7.5, color: '#999999', borderTop: '0.5pt solid #eeeeee', paddingTop: 10 },
});

export interface InvoiceLegalField {
  value: string | null;
  missingLabel: string;
}

function LegalText({ value, missingLabel }: InvoiceLegalField) {
  if (value) return <Text>{value}</Text>;
  return <Text style={styles.legalBlockItalic}>{missingLabel}</Text>;
}

export interface InvoiceItemData {
  name: string;
  variantName: string | null;
  quantity: number;
  unitPriceCents: number;
}

export interface InvoiceOrderData {
  id: string;
  createdAt: string;
  subtotalCents: number;
  shippingCents: number;
  discountCents: number;
  totalCents: number;
  chargedCurrency: Currency;
  chargedAmount: number | null;
  paymentMethod: string | null;
  deliveryName: string | null;
  deliveryStreet: string | null;
  deliveryCity: string | null;
  deliveryPostalCode: string | null;
  deliveryCountry: string | null;
  customerEmail: string | null;
}

const PAYMENT_METHOD_LABEL: Record<string, string> = {
  stripe: 'Carte bancaire (Stripe)',
  fedapay: 'Mobile money (FedaPay)',
  cod: 'Paiement à la livraison',
};

function euros(cents: number): string {
  return `${(cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

export function invoiceRef(orderId: string): string {
  return orderId.slice(0, 8).toUpperCase();
}

export function InvoiceDocument({ order, items, brand }: { order: InvoiceOrderData; items: InvoiceItemData[]; brand: BrandSettings }) {
  const ref = invoiceRef(order.id);
  const date = new Date(order.createdAt).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });
  // Repli total_cents/EUR si charged_amount est NULL (commandes créées avant
  // la migration 023, jamais backfillées — ou anomalie ponctuelle) : voir
  // consigne de la tâche, jamais une devise/montant inventés.
  const hasCharged = order.chargedAmount != null;
  const chargedCurrency: Currency = hasCharged ? order.chargedCurrency : 'EUR';
  const chargedAmount = hasCharged ? (order.chargedAmount as number) : order.totalCents;

  return (
    <Document title={`Facture ${ref}`}>
      <Page size="A4" style={styles.page}>
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.brandName}>{brand.name}</Text>
            <View style={styles.legalBlock}>
              <Text>
                <LegalText value={brand.legalName} missingLabel="Raison sociale à compléter" />
                {brand.legalForm ? `, ${brand.legalForm}` : ''}
              </Text>
              <Text>
                SIRET : <LegalText value={brand.siret} missingLabel="à compléter" />
              </Text>
              <Text>
                <LegalText value={brand.legalAddress} missingLabel="Adresse à compléter" />
              </Text>
              <Text>
                {brand.legalContactEmail ? brand.legalContactEmail : <LegalText value={null} missingLabel="E-mail de contact à compléter" />}
              </Text>
            </View>
          </View>
          <View style={styles.titleBlock}>
            <Text style={styles.title}>FACTURE</Text>
            <Text style={styles.meta}>N° {ref}</Text>
            <Text style={styles.meta}>Date : {date}</Text>
          </View>
        </View>

        <View style={styles.addressesRow}>
          <View style={styles.addressBlock}>
            <Text style={styles.sectionLabel}>Livré à</Text>
            <Text style={styles.addressLine}>{order.deliveryName ?? 'n/a'}</Text>
            <Text style={styles.addressLine}>{order.deliveryStreet ?? ''}</Text>
            <Text style={styles.addressLine}>{[order.deliveryPostalCode, order.deliveryCity].filter(Boolean).join(' ')}</Text>
            <Text style={styles.addressLine}>{order.deliveryCountry ?? ''}</Text>
            {order.customerEmail && <Text style={styles.addressLine}>{order.customerEmail}</Text>}
          </View>
        </View>

        <View style={styles.table}>
          <View style={styles.tableHeaderRow}>
            <Text style={[styles.tableHeaderText, styles.colName]}>Article</Text>
            <Text style={[styles.tableHeaderText, styles.colQty]}>Qté</Text>
            <Text style={[styles.tableHeaderText, styles.colUnit]}>Prix unit.</Text>
            <Text style={[styles.tableHeaderText, styles.colTotal]}>Sous-total</Text>
          </View>
          {items.map((it, i) => (
            <View style={styles.tableRow} key={i}>
              <Text style={styles.colName}>{it.name}{it.variantName ? ` — ${it.variantName}` : ''}</Text>
              <Text style={styles.colQty}>{it.quantity}</Text>
              <Text style={styles.colUnit}>{euros(it.unitPriceCents)}</Text>
              <Text style={styles.colTotal}>{euros(it.unitPriceCents * it.quantity)}</Text>
            </View>
          ))}
        </View>

        <View style={styles.totalsBlock}>
          <View style={styles.totalsRow}>
            <Text style={styles.totalsLabel}>Sous-total</Text>
            <Text>{euros(order.subtotalCents)}</Text>
          </View>
          <View style={styles.totalsRow}>
            <Text style={styles.totalsLabel}>Livraison</Text>
            <Text>{euros(order.shippingCents)}</Text>
          </View>
          {order.discountCents > 0 && (
            <View style={styles.totalsRow}>
              <Text style={styles.totalsLabel}>Remise</Text>
              <Text>-{euros(order.discountCents)}</Text>
            </View>
          )}
          <View style={styles.totalsRowFinal}>
            <Text style={styles.totalsFinalLabel}>Total</Text>
            <Text style={styles.totalsFinalValue}>{euros(order.totalCents)}</Text>
          </View>
          <View style={styles.chargedRow}>
            <Text style={styles.totalsLabel}>Montant réglé</Text>
            <Text style={styles.totalsFinalLabel}>{formatChargedAmount(chargedAmount, chargedCurrency)}</Text>
          </View>
        </View>

        <View style={styles.paymentBlock}>
          <Text>
            Moyen de paiement : {order.paymentMethod ? (PAYMENT_METHOD_LABEL[order.paymentMethod] ?? order.paymentMethod) : 'n/a'}
          </Text>
        </View>

        <View style={styles.footer} fixed>
          <Text>
            {brand.name}
            {brand.legalName ? ` — ${brand.legalName}` : ''}
            {brand.legalForm ? `, ${brand.legalForm}` : ''}
            {brand.siret ? ` — SIRET ${brand.siret}` : ''}
            {'. '}Facture générée électroniquement, sans signature.
          </Text>
        </View>
      </Page>
    </Document>
  );
}
