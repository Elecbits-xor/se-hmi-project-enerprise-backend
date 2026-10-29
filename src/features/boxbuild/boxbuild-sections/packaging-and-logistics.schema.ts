import { z } from '../../../shared/zod.js';
import {
  fileRefList,
  freeText,
  labelList,
  stageHandledBySchema,
} from './common.schema.js';

/**
 * Packaging & Logistics — how the finished units are boxed, labelled and delivered.
 *
 * PROJECT-LEVEL: one shipment of one product, so it is filled once.
 *
 * The only stage with no `files` group of its own — `packagingArtwork` sits at the top
 * level because it is the single attachment the stage takes, and the legacy payload put
 * it there. Kept as-is rather than tidied into a `files` object: the frontend is already
 * the client of this shape.
 */
export const packagingAndLogisticsSchema = z.strictObject({
  stageHandledBy: stageHandledBySchema,
  packagingType: z.string(),
  packagingTypeCustom: freeText().optional(),
  boxFinish: labelList().optional(),
  printingBranding: labelList().optional(),
  packagingArtwork: fileRefList().optional(),
  labelingRequirements: labelList(),
  itemsInPackage: labelList().optional(),
  // Present only when the shipping method is not self-pickup; likewise the consignee pair
  // below, which the stage sends only for the methods that need a delivery address.
  deliveryLocation: freeText().optional(),
  shippingMethod: z.string(),
  consigneeName: freeText().optional(),
  consigneePhone: freeText().optional(),
  // Always sent, possibly blank, and never format-checked: the customer may have no GSTIN (an
  // overseas buyer, or a sample shipment), or not have it to hand yet.
  gstNumber: z.string(),
  // Absent until the customer answers: requirements can be saved incomplete and filled in later.
  insuranceRequired: z.boolean().optional(),
  orderBatchReference: freeText().optional(),
  additionalNotes: freeText().optional(),
});

export type PackagingAndLogisticsInput = z.infer<typeof packagingAndLogisticsSchema>;
