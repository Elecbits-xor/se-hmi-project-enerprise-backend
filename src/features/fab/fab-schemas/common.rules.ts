import type { z } from '../../../shared/zod.js';

/**
 * Cross-field rules shared by every material arm.
 *
 * They live here rather than in each of the six `superRefine`s so the rule has one
 * definition; each arm calls what applies to it and adds its own physics on top. Rules
 * that belong to a single substrate (FR-4's dimension table, Aluminum's panel cap) stay
 * in that material's file, where the narrowed input makes them readable.
 *
 * Companion to common.schema.ts (shared shapes) and common.number.ts (shared numeric sets):
 * between them, everything an arm reuses.
 */

/** The subset of the packaging group these rules read. */
interface PanelFields {
  deliveryFormat: 'single_pcb' | 'panel_by_customer';
  panelRow?: number;
  panelColumn?: number;
}

/**
 * A customer-supplied panel needs its dimensions. The reference leaves both fields
 * optional and unchecked, which lets a panel order reach the fab line with nothing
 * saying how the boards are arranged on it — and lets the vendor mapper send a panel
 * flag with no panel size, which is the shape of request JLCPCB rejects.
 *
 * The mirror case matters too: row/column on a single-PCB order means the customer
 * configured a panel and then chose not to have one, so one of the two is a mistake.
 */
export const checkPanelDimensions = (
  packaging: PanelFields,
  ctx: z.RefinementCtx,
): void => {
  const { deliveryFormat, panelRow, panelColumn } = packaging;

  if (deliveryFormat === 'panel_by_customer') {
    if (panelRow === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['packagingAndHandling', 'panelRow'],
        message: 'Panel row count is required when the delivery format is a panel',
      });
    }
    if (panelColumn === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['packagingAndHandling', 'panelColumn'],
        message: 'Panel column count is required when the delivery format is a panel',
      });
    }
    return;
  }

  if (panelRow !== undefined || panelColumn !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['packagingAndHandling', 'deliveryFormat'],
      message:
        'Panel row/column apply only when the delivery format is a panel by customer',
    });
  }
};
