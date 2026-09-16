/**
 * Helpers partagés entre plusieurs sous-routeurs admin (découpage de
 * l'ancien admin.ts monolithique — voir ./index.ts).
 */

/* Filtre PostgREST "commande comptée comme CA" — paiement à la livraison dès
   la commande passée (vente réelle, rien à confirmer en ligne), OU tout
   moyen de paiement une fois confirmé (paid/shipped/delivered). Exclut
   toujours les commandes annulées, et les paiements en ligne encore
   'pending' (webhook pas encore reçu, migration 012 — les compter
   surestimerait le CA). Partagé entre dashboard (kpis, getStatistics) et
   products (listProducts). */
export const REVENUE_ORDER_FILTER = 'and(payment_method.eq.cod,status.neq.cancelled),status.in.(paid,shipped,delivered)';
