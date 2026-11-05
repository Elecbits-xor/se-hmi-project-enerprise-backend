import createError from 'http-errors';
import type { Logger } from 'pino';
import { catalogue } from './notifications.catalogue.js';
import { toRecipientPolicies } from './notifications.recipient-policies.dto.js';
import type { RecipientPoliciesRepository } from './notifications.recipient-policies.repository.js';
import type {
  RecipientPolicies,
  UpdateRecipientPoliciesInput,
} from './notifications.types.js';

/**
 * Recipient policies (docs/45): the platform chooses, per notification and channel, which of the
 * strategies the code offers decide who receives it. Who is switched off is a separate concern —
 * the settings — so a choice here can never be "nobody".
 */
export const createRecipientPoliciesService = (deps: {
  repo: RecipientPoliciesRepository;
  log: Logger;
}) => {
  const { repo, log } = deps;

  const get = async (): Promise<RecipientPolicies> =>
    toRecipientPolicies(await repo.listPolicies());

  /**
   * Every change is checked against the catalogue before any is written: an unknown notification,
   * or a strategy the notification doesn't support (participants on an event whose record nobody
   * on that side has touched yet), refuses the whole batch.
   */
  const update = async (
    input: UpdateRecipientPoliciesInput,
    membershipId: string,
  ): Promise<RecipientPolicies> => {
    for (const change of input.policies) {
      const entry = Object.hasOwn(catalogue, change.eventType)
        ? catalogue[change.eventType as keyof typeof catalogue]
        : undefined;
      if (!entry) {
        throw createError(422, `${change.eventType} is not a notification`, {
          code: 'NOTIFICATION_EVENT_UNKNOWN',
        });
      }
      const supported: readonly string[] = entry.recipients.supported;
      const unsupported = [...(change.inApp ?? []), ...(change.email ?? [])].filter(
        (strategy) => !supported.includes(strategy),
      );
      if (unsupported.length > 0) {
        throw createError(
          422,
          `${change.eventType} does not support ${[...new Set(unsupported)].join(', ')}`,
          { code: 'NOTIFICATION_STRATEGY_UNSUPPORTED' },
        );
      }
    }
    await repo.applyChanges(input.policies, membershipId);
    log.info(
      { membershipId, changes: input.policies },
      'notification recipient policies updated',
    );
    return get();
  };

  return { get, update };
};

export type RecipientPoliciesService = ReturnType<typeof createRecipientPoliciesService>;
