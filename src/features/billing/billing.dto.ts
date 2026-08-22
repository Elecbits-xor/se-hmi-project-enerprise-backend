import type { AddressRow, BillingProfileRow } from '../../db/schema/index.js';
import type { AddressDto, BillingProfileDto } from './billing.schema.js';

/**
 * Pure row -> response mappers. Each return type is the `z.infer<>` DTO, so a schema change
 * fails to compile here until the mapper is updated — the response can't drift from the docs.
 */

export const toBillingProfileDto = (p: BillingProfileRow): BillingProfileDto => ({
  id: p.id,
  legalName: p.legalName,
  tradeName: p.tradeName,
  taxId: p.taxId,
  taxIdType: p.taxIdType,
  line1: p.line1,
  line2: p.line2,
  city: p.city,
  state: p.state,
  stateCode: p.stateCode,
  postalCode: p.postalCode,
  country: p.country,
  email: p.email,
  phone: p.phone,
  isDefault: p.isDefault,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

export const toAddressDto = (a: AddressRow): AddressDto => ({
  id: a.id,
  type: a.type,
  label: a.label,
  companyName: a.companyName,
  line1: a.line1,
  line2: a.line2,
  city: a.city,
  state: a.state,
  stateCode: a.stateCode,
  postalCode: a.postalCode,
  country: a.country,
  contactName: a.contactName,
  contactPhone: a.contactPhone,
  details: a.details ?? null,
  isDefault: a.isDefault,
  createdAt: a.createdAt.toISOString(),
  updatedAt: a.updatedAt.toISOString(),
});
