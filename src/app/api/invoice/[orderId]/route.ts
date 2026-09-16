/* /api/invoice/[orderId] — Génère et sert la facture PDF d'une commande.
 *
 * Autorisation : DÉLIBÉRÉMENT déléguée à la RLS Postgres plutôt qu'à un check
 * de rôle applicatif dupliqué. `createServerSupabaseClient()` (client anon +
 * cookies de session, PAS service_role) applique automatiquement les mêmes
 * policies que le reste du site :
 *   - "orders_user_select" (migration 001)  : auth.uid() = orders.user_id
 *   - "orders_admin_select" (migration 006) : public.is_admin() — même
 *     fonction que celle utilisée par adminProcedure (src/server/trpc/init.ts).
 * Résultat : un client connecté ne voit QUE ses propres commandes, un admin
 * voit tout, et une commande invité (orders.user_id IS NULL, guest_email) —
 * pour laquelle auth.uid() = NULL n'est JAMAIS vrai — n'est visible que par
 * l'admin. Fail-closed par construction : si aucune policy ne matche, la
 * query renvoie 0 ligne, jamais une erreur qui fuiterait l'existence de la
 * commande.
 *
 * GAP CONNU (documenté, PAS implémenté ici — décision de sécurité qui
 * dépasse le mandat de cette tâche) : un client invité n'a par définition
 * aucune session, donc ne peut jamais satisfaire "orders_user_select" —
 * il n'a AUCUN moyen de télécharger sa propre facture depuis cette route,
 * seul l'admin le peut pour l'instant (il peut la renvoyer par e-mail au
 * besoin). Un accès public par orderId nu serait une fuite de données
 * (adresse/e-mail devinable via un UUID) — hors de question. Si un besoin
 * réel émerge, la solution correcte est un lien signé à durée de vie limitée
 * envoyé par e-mail (token dédié, pas l'UUID de la commande), à trancher par
 * Kody/Fresnel avant implémentation.
 */

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { renderToBuffer } from '@react-pdf/renderer';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getBrandSettings } from '@/lib/settings/service';
import { InvoiceDocument, invoiceRef, type InvoiceItemData, type InvoiceOrderData } from '@/lib/invoice/InvoiceDocument';
import type { Currency } from '@/lib/money';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Génération PDF pure JS (pas de Chrome headless) — reste largement sous la
// limite Hobby (10s), mais une requête DB lente ne doit pas se faire tuer
// silencieusement sans réponse propre. Même ordre de grandeur que /api/tryon.
export const maxDuration = 30;

const ParamsSchema = z.object({ orderId: z.string().uuid() });

type OrderRow = {
  id: string;
  user_id: string | null;
  guest_email: string | null;
  created_at: string;
  subtotal_cents: number;
  shipping_cents: number;
  discount_cents: number;
  total_cents: number;
  charged_currency: Currency;
  charged_amount: number | null;
  payment_method: string | null;
  delivery_name: string | null;
  delivery_street: string | null;
  delivery_city: string | null;
  delivery_postal_code: string | null;
  delivery_country: string | null;
};

type ItemRow = {
  quantity: number;
  unit_price_cents: number;
  wigs: { name: string } | { name: string }[] | null;
  wig_variants: { variant_name: string } | { variant_name: string }[] | null;
};

function one<T>(v: T | T[] | null): T | null {
  if (!v) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

export async function GET(_req: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const rawParams = await params;
  const parsed = ParamsSchema.safeParse(rawParams);
  if (!parsed.success) {
    return NextResponse.json({ error: 'INVALID_ORDER_ID' }, { status: 400 });
  }
  const { orderId } = parsed.data;

  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
  }

  // RLS (voir commentaire d'en-tête) : ne renvoie une ligne que si l'appelant
  // est le propriétaire de la commande ou un admin.
  const { data: order, error: orderError } = await supabase
    .from('orders')
    .select(`
      id, user_id, guest_email, created_at,
      subtotal_cents, shipping_cents, discount_cents, total_cents,
      charged_currency, charged_amount, payment_method,
      delivery_name, delivery_street, delivery_city, delivery_postal_code, delivery_country
    `)
    .eq('id', orderId)
    .maybeSingle<OrderRow>();

  if (orderError) {
    console.error('[invoice] lecture commande échouée:', orderError.message);
    return NextResponse.json({ error: 'INTERNAL' }, { status: 500 });
  }
  if (!order) {
    // Couvre : commande inexistante, commande d'un autre client, ou commande
    // invitée demandée par un non-admin — jamais distingué dans la réponse.
    return NextResponse.json({ error: 'NOT_FOUND' }, { status: 404 });
  }

  const { data: itemRows, error: itemsError } = await supabase
    .from('order_items')
    .select('quantity, unit_price_cents, wigs:wig_id(name), wig_variants:variant_id(variant_name)')
    .eq('order_id', orderId)
    .returns<ItemRow[]>();

  if (itemsError) {
    console.error('[invoice] lecture articles échouée:', itemsError.message);
    return NextResponse.json({ error: 'INTERNAL' }, { status: 500 });
  }

  let customerEmail: string | null = order.guest_email;
  if (order.user_id) {
    const { data: profile } = await supabase.from('users').select('email').eq('id', order.user_id).maybeSingle();
    customerEmail = (profile?.email as string | undefined) ?? customerEmail;
  }

  const brand = await getBrandSettings();

  const items: InvoiceItemData[] = (itemRows ?? []).map((row) => ({
    name: one(row.wigs)?.name ?? 'Produit supprimé',
    variantName: one(row.wig_variants)?.variant_name ?? null,
    quantity: row.quantity,
    unitPriceCents: row.unit_price_cents,
  }));

  const orderData: InvoiceOrderData = {
    id: order.id,
    createdAt: order.created_at,
    subtotalCents: order.subtotal_cents,
    shippingCents: order.shipping_cents,
    discountCents: order.discount_cents,
    totalCents: order.total_cents,
    chargedCurrency: order.charged_currency,
    chargedAmount: order.charged_amount,
    paymentMethod: order.payment_method,
    deliveryName: order.delivery_name,
    deliveryStreet: order.delivery_street,
    deliveryCity: order.delivery_city,
    deliveryPostalCode: order.delivery_postal_code,
    deliveryCountry: order.delivery_country,
    customerEmail,
  };

  let pdfBuffer: Buffer;
  try {
    pdfBuffer = await renderToBuffer(InvoiceDocument({ order: orderData, items, brand }));
  } catch (err) {
    console.error('[invoice] rendu PDF échoué:', err);
    return NextResponse.json({ error: 'PDF_RENDER_FAILED' }, { status: 500 });
  }

  const ref = invoiceRef(order.id);
  return new NextResponse(new Uint8Array(pdfBuffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="facture-${ref}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
