-- ╔════════════════════════════════════════════════════════════════════════╗
-- ║ Migration 023 : orders.charged_currency / charged_amount                ║
-- ╚════════════════════════════════════════════════════════════════════════╝
--
-- Jusqu'ici, le sélecteur de devise (FCFA/EUR/USD, Phase 3) ne changeait que
-- l'affichage : le checkout facturait TOUJOURS en EUR (Stripe) ou XOF via un
-- peg fixe (FedaPay), quelle que soit la devise affichée au client. Décision
-- Fresnel 2026-09-15 : facturer réellement dans la devise choisie.
--
-- `orders.total_cents` reste la devise canonique interne (centimes d'euro,
-- utilisée pour les points fidélité, les remises, les stats admin) — jamais
-- touchée. Ces 2 colonnes ne sont qu'un ENREGISTREMENT de ce qui a été
-- réellement facturé/collecté, pour la compta et l'affichage email/admin.
--
-- `charged_amount` est en unité mineure de `charged_currency` : centimes
-- pour EUR/USD, francs entiers pour XOF (devise zéro-décimale, cf.
-- src/lib/money.ts `eurCentsToXof`).

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS charged_currency TEXT NOT NULL DEFAULT 'EUR' CHECK (charged_currency IN ('EUR', 'USD', 'XOF')),
  ADD COLUMN IF NOT EXISTS charged_amount INT;

-- Backfill des commandes existantes : tout a été facturé en EUR jusqu'ici.
UPDATE orders SET charged_amount = total_cents WHERE charged_amount IS NULL;

-- ════════════════════════════════════════════════════════════════════════
-- FIN MIGRATION 023
-- ════════════════════════════════════════════════════════════════════════
