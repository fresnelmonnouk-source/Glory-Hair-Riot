/**
 * tRPC router admin — réservé aux comptes role='admin'.
 *
 * Utilise adminProcedure (voir ../../init.ts) qui :
 * - Vérifie auth (ctx.user existe)
 * - Vérifie role (SELECT users.role = 'admin')
 * - Throw FORBIDDEN sinon
 *
 * Ancien monolithe (1055 lignes, admin.ts) découpé par domaine — un
 * sous-routeur par fichier dans ce dossier, recombinés ici via
 * mergeRouters() pour que les procédures restent appelées à plat
 * (trpc.admin.xxx, comme avant : mergeRouters fusionne au même niveau,
 * contrairement à router({ sub: subRouter }) qui imbriquerait un namespace
 * et casserait tous les appels front existants).
 */

import { mergeRouters } from '../../init';
import { adminDashboardRouter } from './dashboard';
import { adminOrdersRouter } from './orders';
import { adminProductsRouter } from './products';
import { adminCustomersRouter } from './customers';
import { adminFlagsRouter } from './flags';
import { adminPaymentsRouter } from './payments';
import { adminSmtpRouter } from './smtp';
import { adminPacksRouter } from './packs';
import { adminArticlesRouter } from './articles';
import { adminNewsletterRouter } from './newsletter';

export const adminRouter = mergeRouters(
  adminDashboardRouter,
  adminOrdersRouter,
  adminProductsRouter,
  adminCustomersRouter,
  adminFlagsRouter,
  adminPaymentsRouter,
  adminSmtpRouter,
  adminPacksRouter,
  adminArticlesRouter,
  adminNewsletterRouter,
);
