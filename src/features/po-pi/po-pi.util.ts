import type { PoPiStatus } from '../../shared/constants/constants.js';

/**
 * Pure PO/PI helpers with no I/O — kept out of the repository (which is DB-only).
 */

/**
 * Why checkout is blocked, given the project's active PO/PI agreement status (or null when none is
 * in flight) — a specific reason naming the pending step, so the customer knows what to do next.
 * `pi_accepted` is the only unblocked state, so it isn't represented here.
 */
export const poPiCheckoutBlockedReason = (status: PoPiStatus | null): string => {
  switch (status) {
    case 'po_issued':
      return 'The PO is awaiting the vendor’s acceptance';
    case 'po_accepted':
      return 'The vendor has accepted the PO but has not issued the PI yet';
    case 'pi_issued':
      return 'The PI is awaiting your acceptance';
    default:
      // No active agreement (none raised, or the last was rejected/cancelled).
      return 'Raise a PO and complete the PO/PI approval before checkout';
  }
};

/**
 * Why a new PO can't be raised — the project already has an in-flight agreement. Names the stage
 * it's at, from the customer's point of view, so the message is actionable rather than "already
 * active". Only ever called with a non-terminal status.
 */
export const poPiActiveConflictReason = (status: PoPiStatus): string => {
  switch (status) {
    case 'po_accepted':
      return 'The vendor has accepted your PO and will send the proforma invoice — no new PO can be raised.';
    case 'pi_issued':
      return 'A proforma invoice is awaiting your acceptance — no new PO can be raised.';
    case 'pi_accepted':
      return 'This project’s PO/PI is already approved — you can proceed to checkout.';
    default: // po_issued
      return 'A purchase order has already been raised and is awaiting the vendor’s response.';
  }
};
