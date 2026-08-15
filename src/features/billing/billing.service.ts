import createError from 'http-errors';
import type { AddressType } from '../../shared/constants/constants.js';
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
    const outcome = await repo.deleteBillingProfile(orgId, id);
    if ('ok' in outcome) return;
    if (outcome.reason === 'not_found')
      throw createError(404, 'Billing profile not found');
    // The default is protected: an org must always keep a default billing profile,
    // so a client has to promote another one first.
    throw createError(
      409,
      'Cannot delete the default billing profile; set another profile as default first',
      { code: 'DEFAULT_BILLING_PROFILE_DELETE' },
    );
  };

  // --- Shipping addresses ---------------------------------------------------

  const createAddress = async (
    orgId: string,
    input: CreateAddressInput,
  ): Promise<AddressDto> => {
    try {
      return toAddressDto(await repo.createAddress(orgId, input));
    } catch (err) {
      // uq_addresses_registered: an org may hold only one registered address. (Create
      // never sets is_default, so the only unique index it can hit is this one.)
      if ((err as { code?: string }).code === '23505') {
        throw createError(
          409,
          'This organization already has a registered address; update the existing one instead',
          { code: 'REGISTERED_ADDRESS_EXISTS' },
        );
      }
      throw err;
    }
  };

  const listAddresses = async (
    orgId: string,
    type?: AddressType,
  ): Promise<AddressDto[]> => (await repo.listAddresses(orgId, type)).map(toAddressDto);

  const getAddress = async (orgId: string, id: string): Promise<AddressDto> => {
    const row = await repo.findAddress(orgId, id);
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
    const outcome = await repo.deleteAddress(orgId, id);
    if ('ok' in outcome) return;
    if (outcome.reason === 'not_found') throw createError(404, 'Address not found');
    // The default is protected (either type): an org must always keep a default address
    // of the kind it has, so a client has to promote another one first.
    throw createError(
      409,
      'Cannot delete the default address; set another address as default first',
      { code: 'DEFAULT_ADDRESS_DELETE' },
    );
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
