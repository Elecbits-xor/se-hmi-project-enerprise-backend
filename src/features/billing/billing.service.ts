import createError from 'http-errors';
import { toAddressDto, toBillingProfileDto } from './billing.dto.js';
import type { BillingRepository } from './billing.repository.js';
import type {
  AddressDto,
  BillingProfileDto,
  CreateAddressInput,
  CreateBillingProfileInput,
  UpdateAddressInput,
  UpdateBillingProfileInput,
} from './billing.schema.js';

/**
 * Billing/shipping management: create and maintain the reusable billing profiles and
 * shipping addresses a checkout later snapshots. Thin over the repository — the repo owns
 * the single-default transaction; here we shape responses and turn "not found" into a 404.
 */
export const createBillingService = (deps: { repo: BillingRepository }) => {
  const { repo } = deps;

  // --- Billing profiles -----------------------------------------------------

  const createBillingProfile = async (
    orgId: string,
    input: CreateBillingProfileInput,
  ): Promise<BillingProfileDto> =>
    toBillingProfileDto(await repo.createBillingProfile(orgId, input));

  const listBillingProfiles = async (orgId: string): Promise<BillingProfileDto[]> =>
    (await repo.listBillingProfiles(orgId)).map(toBillingProfileDto);

  const getBillingProfile = async (
    orgId: string,
    id: string,
  ): Promise<BillingProfileDto> => {
    const row = await repo.findBillingProfile(orgId, id);
    if (!row) throw createError(404, 'Billing profile not found');
    return toBillingProfileDto(row);
  };

  const updateBillingProfile = async (
    orgId: string,
    id: string,
    patch: UpdateBillingProfileInput,
  ): Promise<BillingProfileDto> => {
    const row = await repo.updateBillingProfile(orgId, id, patch);
    if (!row) throw createError(404, 'Billing profile not found');
    return toBillingProfileDto(row);
  };

  const deleteBillingProfile = async (orgId: string, id: string): Promise<void> => {
    if (!(await repo.deleteBillingProfile(orgId, id))) {
      throw createError(404, 'Billing profile not found');
    }
  };

  // --- Shipping addresses ---------------------------------------------------

  const createAddress = async (
    orgId: string,
    input: CreateAddressInput,
  ): Promise<AddressDto> => toAddressDto(await repo.createAddress(orgId, input));

  const listAddresses = async (orgId: string): Promise<AddressDto[]> =>
    (await repo.listAddresses(orgId)).map(toAddressDto);

  const getAddress = async (orgId: string, id: string): Promise<AddressDto> => {
    const row = await repo.findShippingAddress(orgId, id);
    if (!row) throw createError(404, 'Address not found');
    return toAddressDto(row);
  };

  const updateAddress = async (
    orgId: string,
    id: string,
    patch: UpdateAddressInput,
  ): Promise<AddressDto> => {
    const row = await repo.updateAddress(orgId, id, patch);
    if (!row) throw createError(404, 'Address not found');
    return toAddressDto(row);
  };

  const deleteAddress = async (orgId: string, id: string): Promise<void> => {
    if (!(await repo.deleteAddress(orgId, id))) {
      throw createError(404, 'Address not found');
    }
  };

  return {
    createBillingProfile,
    listBillingProfiles,
    getBillingProfile,
    updateBillingProfile,
    deleteBillingProfile,
    createAddress,
    listAddresses,
    getAddress,
    updateAddress,
    deleteAddress,
  };
};

export type BillingService = ReturnType<typeof createBillingService>;
