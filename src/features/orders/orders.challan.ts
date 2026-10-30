import type { DeliveryChallanRow } from '../../db/schema/shipments.js';
import type { DeliveryChallanPurpose } from '../../shared/constants/constants.js';
import { toAddressSnapshot } from './orders.dto.js';
import type { ShipmentDetailRow, ShipmentItemDetailRow } from './orders.repository.js';
import type { AddressSnapshot } from './orders.schema.js';

/**
 * What a delivery challan SAYS, worked out from the challan and the consignment it was issued
 * for. The page itself is `orders.challan.html.ts`. Pure.
 *
 * Ported from the frontend's `DeliveryChallanDocument`, which drew the challan in the browser and
 * screenshotted it: the same fields, by the same rules, so a server-rendered challan reads as the
 * browser-drawn ones already filed do.
 *
 * Read from the consignment at render time rather than copied into the challan record, as before:
 * issuing a challan freezes the consignment, and the rendered PDF is the frozen record.
 */

/** Bumped when the challan's content or layout changes, for a challan rendered again. */
export const DELIVERY_CHALLAN_TEMPLATE_VERSION = 1;

/** Printed as "Challan Type". Plain words, matching what the issuer picked from. */
export const DELIVERY_CHALLAN_PURPOSE_LABELS: Record<DeliveryChallanPurpose, string> = {
  supply: 'Supply',
  job_work: 'Job Work',
  sale_on_approval: 'Supply on Approval',
  sales_return: 'Sales Return',
  line_sales: 'Line Sales',
  knocked_down_supply: 'SKD / CKD Supply',
  exhibition_or_fairs: 'Exhibition or Fairs',
  own_use: 'For Own Use',
  export: 'Export',
  recipient_not_known: 'Recipient Not Known',
  others: 'Others',
};

export type DeliveryChallanModel = {
  // The REGISTERED name from the billing profile, which is what a tax document must carry.
  issuerName: string;
  issuerAddressLines: string[];
  // "GSTIN : 29ABCDE1234F1Z5", labelled by its own scheme: the same field is a VAT number in
  // the EU and an EIN in the US.
  issuerTaxLine: string | null;
  challanNumber: string;
  challanDate: string;
  purpose: string;
  shipmentNumber: string;
  placeOfSupply: string | null;
  deliverToName: string | null;
  deliverToLines: string[];
  lines: { name: string; mpn: string | null; quantity: number }[];
  totalQuantity: number;
  notes: string | null;
};

const addressLines = (address: AddressSnapshot | null): string[] =>
  address
    ? [
        address.company,
        address.line1,
        address.line2,
        [address.city, address.state, address.pincode].filter(Boolean).join(', '),
        address.country,
        address.phone ? `Phone: ${address.phone}` : null,
      ].filter((line): line is string => Boolean(line))
    : [];

export const buildDeliveryChallan = (
  challan: DeliveryChallanRow,
  shipment: ShipmentDetailRow,
  items: ShipmentItemDetailRow[],
): DeliveryChallanModel => {
  const billing = shipment.sellerBilling;
  /*
   * The consignment's own ship-from where it has one, the registered billing address where it
   * does not. The snapshot is nullable, and a challan printing a tax number above an empty
   * address is worse than one printing the registered office.
   */
  const shipFrom = toAddressSnapshot(shipment.shipFromSnapshot);
  const consignor: AddressSnapshot | null =
    shipFrom ??
    (billing
      ? {
          name: null,
          company: billing.legalName,
          line1: billing.line1,
          line2: billing.line2,
          city: billing.city,
          state: billing.state,
          pincode: billing.postalCode,
          stateCode: null,
          country: billing.country,
          phone: null,
        }
      : null);
  const shipTo = toAddressSnapshot(shipment.shipToSnapshot);

  return {
    issuerName: billing?.legalName || consignor?.company || shipment.sellerOrgName,
    // The first line is the company, already printed as the name above it.
    issuerAddressLines: addressLines(consignor).slice(1),
    issuerTaxLine: billing?.taxId
      ? `${(billing.taxIdType || 'Tax ID').toUpperCase()} : ${billing.taxId}`
      : null,
    challanNumber: challan.challanNumber,
    challanDate: challan.challanDate,
    purpose: DELIVERY_CHALLAN_PURPOSE_LABELS[challan.purpose],
    shipmentNumber: shipment.shipmentNumber,
    placeOfSupply: shipment.placeOfSupply,
    deliverToName: shipTo?.name || shipTo?.company || null,
    deliverToLines: addressLines(shipTo),
    lines: items.map((item) => ({
      name: item.name,
      mpn: item.shippedMpnOrName,
      quantity: item.quantity,
    })),
    totalQuantity: items.reduce((sum, item) => sum + item.quantity, 0),
    notes: challan.notes,
  };
};

export const deliveryChallanFilename = (challan: DeliveryChallanRow): string =>
  `${challan.challanNumber.replace(/[^\w.-]+/g, '-')}.pdf`;
