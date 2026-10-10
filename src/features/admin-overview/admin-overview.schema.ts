import { z } from '../../shared/zod.js';

/**
 * One row on the admin home. Compact on purpose: the page renders a title, a line under it
 * and a status, then links with the ids. It does not need each module's full list DTO, and
 * one shape is what lets two modules share a list.
 *
 * `side` is which end this org is on, in the home's words. `bought` is the customer / buyer
 * end, `sold` the vendor / seller end.
 */
const attention = {
  id: z.string().uuid(),
  title: z.string(),
  subtitle: z.string(),
  status: z.string(),
  updatedAt: z.string().datetime(),
};

const side = z.enum(['bought', 'sold']);

/** Something that has already gone wrong: a failed inspection, an open report, a late box. */
export const adminOverviewExceptionSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('iqc_rejected'),
      taskId: z.string().uuid(),
      ...attention,
    }),
    z.object({
      kind: z.literal('ncr_open'),
      ncrId: z.string().uuid(),
      ...attention,
    }),
    z.object({
      kind: z.literal('shipment_delayed'),
      orderId: z.string().uuid(),
      shipmentId: z.string().uuid(),
      side,
      ...attention,
    }),
  ])
  .openapi('AdminOverviewException');

/**
 * Paper that is mid-handshake: a purchase order or invoice one side still has to answer,
 * or an order that is still open. `phase` says which half of the project PO/PI tab to open.
 */
export const adminOverviewMotionSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('purchase_order'),
      projectId: z.string().uuid(),
      phase: z.enum(['po', 'pi']),
      side,
      ...attention,
    }),
    z.object({
      kind: z.literal('order'),
      orderId: z.string().uuid(),
      side,
      ...attention,
    }),
  ])
  .openapi('AdminOverviewMotion');

/**
 * The admin home in one read.
 *
 * Every count is a module list's `total` under the filter the card links toward, except the
 * two consignment figures: no module lists shipments across both sides of an order. Money,
 * inventory and scorecards are absent — this board is what is waiting, not how the month went.
 *
 * `boughtWaiting` is proforma invoices this org, as customer, has not answered.
 * `soldPoToAccept` and `soldPiToIssue` are the vendor end: a purchase order to accept, then
 * an invoice to send. `atTheGate` is receipts that have not had a GRN cut yet.
 * `inspectionsOpen` is work still on the inspection bench, and `inspectionsRejected` is the
 * failed ones, which are an exception rather than open work.
 */
export const adminOverviewSchema = z
  .object({
    org: z.object({ name: z.string() }),
    counts: z.object({
      boughtWaiting: z.number().int().nonnegative(),
      soldPoToAccept: z.number().int().nonnegative(),
      soldPiToIssue: z.number().int().nonnegative(),
      atTheGate: z.number().int().nonnegative(),
      inspectionsOpen: z.number().int().nonnegative(),
      inspectionsRejected: z.number().int().nonnegative(),
      ncrsOpen: z.number().int().nonnegative(),
      capasOpen: z.number().int().nonnegative(),
      consignmentsReady: z.number().int().nonnegative(),
      consignmentsDelayed: z.number().int().nonnegative(),
    }),
    exceptions: z.array(adminOverviewExceptionSchema),
    inMotion: z.array(adminOverviewMotionSchema),
  })
  .openapi('AdminOverview');

export type AdminOverviewResponse = z.infer<typeof adminOverviewSchema>;
export type AdminOverviewException = z.infer<typeof adminOverviewExceptionSchema>;
export type AdminOverviewMotion = z.infer<typeof adminOverviewMotionSchema>;
