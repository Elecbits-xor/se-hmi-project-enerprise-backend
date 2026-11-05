import { z } from '../../../shared/zod.js';
import { accountEvents } from './account.events.js';
import { boxbuildEvents } from './boxbuild.events.js';
import { chatEvents } from './chat.events.js';
import { documentEvents } from './documents.events.js';
import { poPiEvents } from './po-pi.events.js';
import { qualityEvents } from './quality.events.js';
import { receivingEvents } from './receiving.events.js';
import { assemblyEvents } from './assembly.events.js';
import { fabEvents } from './fab.events.js';
import { inventoryEvents } from './inventory.events.js';
import { logisticsEvents } from './logistics.events.js';
import { paymentEvents } from './payments.events.js';
import { rfqEvents } from './rfq.events.js';
import { sourcingEvents } from './sourcing.events.js';
import { submissionEvents } from './submissions.events.js';
import { termsEvents } from './terms.events.js';

/**
 * The notification event catalogue — every event a feature may announce, as one Zod discriminated
 * union on `type`. It is the contract between the API (which publishes) and the notification
 * processor (which consumes), so a payload change fails to compile on both sides.
 *
 * Each domain keeps its events in its own `<domain>.events.ts`; adding a domain is one spread
 * here. `type` is free text in the DB, so a new event needs no migration.
 */
export const notificationEventSchema = z.discriminatedUnion('type', [
  ...poPiEvents,
  ...boxbuildEvents,
  ...rfqEvents,
  ...sourcingEvents,
  ...assemblyEvents,
  ...fabEvents,
  ...termsEvents,
  ...chatEvents,
  ...documentEvents,
  ...receivingEvents,
  ...qualityEvents,
  ...inventoryEvents,
  ...logisticsEvents,
  ...paymentEvents,
  ...submissionEvents,
  ...accountEvents,
]);
