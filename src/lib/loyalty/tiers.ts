/* Paliers fidélité Glory Club — seuils et récompenses PUBLIÉS (copy déjà
 * affichée dans FidelitePanel/CompteRiot.tsx et FideliteRiot.tsx), ne pas
 * changer les chiffres/libellés sans revalider avec Fresnel :
 *   Bronze : 0    à 500  pts → -5% sur la 1ère commande
 *   Argent : 500  à 1500 pts → +1 essai Premium (permanent — voir migration
 *            024 : aucun mécanisme de reset mensuel n'existe dans ce projet,
 *            pour aucun palier ; construire un vrai reset calendaire serait
 *            un chantier séparé)
 *   Or     : 1500 à 3000 pts → Livraison express offerte
 *   VIP    : 3000+       pts → Atelier Paris 9 · pose VIP (suivi manuel/CRM,
 *            non automatisable par du code — aucune logique ici)
 *
 * Le calcul RÉEL de `users.tier` depuis `users.points` vit exclusivement en
 * base (trigger `update_user_tier` / `user_tier_auto_update`, migration
 * 002, ré-appliqué défensivement en migration 024) — ce module ne fait QUE
 * dériver un avantage depuis une valeur de tier déjà connue (lue en base),
 * jamais recalculer un tier depuis des points côté application, pour ne
 * jamais diverger de la source de vérité SQL.
 */

export type LoyaltyTier = 'bronze' | 'argent' | 'or' | 'vip';

function isLoyaltyTier(value: unknown): value is LoyaltyTier {
  return value === 'bronze' || value === 'argent' || value === 'or' || value === 'vip';
}

/** Argent et au-dessus (Or, VIP hérite de l'avantage Argent) — +1 essai Premium. */
export function hasArgentPerk(tier: string | null | undefined): boolean {
  return isLoyaltyTier(tier) && tier !== 'bronze';
}

/** Or et au-dessus (VIP hérite de l'avantage Or) — livraison express offerte. */
export function hasOrPerk(tier: string | null | undefined): boolean {
  return tier === 'or' || tier === 'vip';
}
