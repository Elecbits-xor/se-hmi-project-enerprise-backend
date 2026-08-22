import { z } from '../../shared/zod.js';
import { ADDRESS_TYPES } from '../../shared/constants/constants.js';

/**
 * Request + response schemas for billing profiles (tax identity + registered billing
 * address) and shipping addresses. Both are snapshotted onto the order at checkout, so
 * these manage the reusable source records, not anything already issued.
 */

// --- Billing profiles -------------------------------------------------------

const billingProfileFields = {
  legalName: z.string().trim().min(1).max(200),
  tradeName: z.string().trim().max(200).nullish(),
  taxId: z.string().trim().max(50).nullish(),
  taxIdType: z.string().trim().max(20).nullish(),
  line1: z.string().trim().max(200).nullish(),
  line2: z.string().trim().max(200).nullish(),
  city: z.string().trim().max(100).nullish(),
  state: z.string().trim().max(100).nullish(),
  stateCode: z.string().trim().max(10).nullish(),
  postalCode: z.string().trim().max(20).nullish(),
  country: z.string().trim().length(2).nullish(), // ISO 3166-1 alpha-2
  email: z.string().trim().email().max(200).nullish(),
  phone: z.string().trim().max(30).nullish(),
};

export const createBillingProfileSchema = z
  .object(billingProfileFields)
  .strict()
  .openapi('CreateBillingProfile');

// `isDefault` is set here (promote an existing profile), not at create time — a new
// profile is never default until explicitly made one.
export const updateBillingProfileSchema = z
  .object({ ...billingProfileFields, isDefault: z.boolean() })
  .partial()
  .strict()
  .openapi('UpdateBillingProfile');

export const billingProfileSchema = z
  .object({
    id: z.string().uuid(),
    legalName: z.string(),
    tradeName: z.string().nullable(),
    taxId: z.string().nullable(),
    taxIdType: z.string().nullable(),
    line1: z.string().nullable(),
    line2: z.string().nullable(),
    city: z.string().nullable(),
    state: z.string().nullable(),
    stateCode: z.string().nullable(),
    postalCode: z.string().nullable(),
    country: z.string().nullable(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    isDefault: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('BillingProfile');

export const billingProfileListSchema = z
  .array(billingProfileSchema)
  .openapi('BillingProfileList');

export type CreateBillingProfileInput = z.infer<typeof createBillingProfileSchema>;
export type UpdateBillingProfileInput = z.infer<typeof updateBillingProfileSchema>;
export type BillingProfileDto = z.infer<typeof billingProfileSchema>;

// --- Shipping addresses -----------------------------------------------------

const addressFields = {
  label: z.string().trim().max(100).nullish(),
  companyName: z.string().trim().max(200).nullish(),
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).nullish(),
  city: z.string().trim().max(100).nullish(),
  state: z.string().trim().max(100).nullish(),
  stateCode: z.string().trim().max(10).nullish(),
  postalCode: z.string().trim().max(20).nullish(),
  country: z.string().trim().length(2).nullish(),
  contactName: z.string().trim().max(120).nullish(),
  contactPhone: z.string().trim().max(30).nullish(),
  details: z.record(z.string(), z.unknown()).nullish(),
};

export const createAddressSchema = z
  .object({
    // Which kind of address this is. Defaults to 'shipping' (the common case, and
    // backward-compatible with clients that omit it). 'registered' is the org's one
    // legal address — a second is rejected by the uq_addresses_registered index.
    type: z.enum(ADDRESS_TYPES).default('shipping'),
    ...addressFields,
  })
  .strict()
  .openapi('CreateAddress');

// `isDefault` is set here (promote an existing address), not at create time.
export const updateAddressSchema = z
  .object({ ...addressFields, isDefault: z.boolean() })
  .partial()
  .strict()
  .openapi('UpdateAddress');

// Optional filter for the address list. Omitted = both types (the default, so a
// client that just wants everything sends nothing).
export const listAddressesQuerySchema = z.object({
  type: z.enum(ADDRESS_TYPES).optional(),
});

export type ListAddressesQuery = z.infer<typeof listAddressesQuerySchema>;

export const addressSchema = z
  .object({
    id: z.string().uuid(),
    type: z.string(),
    label: z.string().nullable(),
    companyName: z.string().nullable(),
    line1: z.string(),
    line2: z.string().nullable(),
    city: z.string().nullable(),
    state: z.string().nullable(),
    stateCode: z.string().nullable(),
    postalCode: z.string().nullable(),
    country: z.string().nullable(),
    contactName: z.string().nullable(),
    contactPhone: z.string().nullable(),
    details: z.unknown().nullable(),
    isDefault: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('Address');

export const addressListSchema = z.array(addressSchema).openapi('AddressList');

export type CreateAddressInput = z.infer<typeof createAddressSchema>;
export type UpdateAddressInput = z.infer<typeof updateAddressSchema>;
export type AddressDto = z.infer<typeof addressSchema>;
