import type { DbClient } from '../../db/client.js';
import type { ServiceType } from '../../shared/constants/constants.js';
import { createAssemblyCheckoutContributor } from '../assembly/assembly.checkout.js';
import { createBoxBuildCheckoutContributor } from '../boxbuild/boxbuild.checkout.js';
import {
  createSourcingCheckoutContributor,
  // createSourcingFulfilmentHandler, // PHASE 2 (fulfilment)
} from '../sourcing/sourcing.checkout.js';
import { createFabCheckoutContributor } from '../fab/fab.checkout.js';
import type { CheckoutContributor } from './checkout.types.js';
// import type { FulfilmentHandler } from './checkout.types.js'; // PHASE 2 (fulfilment)

/**
 * The checkout strategy registry — the ONE place to extend for a new service. Both maps
 * are TOTAL over `ServiceType`, so adding a value to SERVICE_TYPES fails to compile until
 * its contributor + fulfilment handler are registered here. The payment/order core
 * resolves by type and never changes.
 */
const CHECKOUT_CONTRIBUTORS: Record<ServiceType, (db: DbClient) => CheckoutContributor> =
  {
    component_sourcing: createSourcingCheckoutContributor,
    pcb_assembly: createAssemblyCheckoutContributor,
    pcb_fabrication: createFabCheckoutContributor,
    boxbuild: createBoxBuildCheckoutContributor,
  };

// --- PAYMENTS PHASE 2 (fulfilment) — re-enable later ---
// const FULFILMENT_HANDLERS: Record<ServiceType, (db: DbClient) => FulfilmentHandler> = {
//   component_sourcing: createSourcingFulfilmentHandler,
// };
// --- end PHASE 2 ---

/** The checkout contributor for a service, built with the request/tx-scoped db. */
export const getCheckoutContributor = (
  db: DbClient,
  type: ServiceType,
): CheckoutContributor => CHECKOUT_CONTRIBUTORS[type](db);

// --- PAYMENTS PHASE 2 (fulfilment) — re-enable later ---
// The fulfilment handler for a service, built with the request/tx-scoped db.
// export const getFulfilmentHandler = (
//   db: DbClient,
//   type: ServiceType,
// ): FulfilmentHandler => FULFILMENT_HANDLERS[type](db);
// --- end PHASE 2 ---
