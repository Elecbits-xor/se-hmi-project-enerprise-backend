import type { PortalType } from '../../shared/constants/constants.js';
import type { NotificationsRepository } from './notifications.repository.js';
import type {
  Audience,
  Channel,
  NotificationCategory,
  NotificationEventType,
  ProcessorDeps,
  RecipientContact,
} from './notifications.types.js';

/**
 * The recipient policy — the one place that decides WHO inside an event's audience receives it,
 * per channel. Rules only name the audience (which org's face an event is for); this picks the
 * members. Who should receive what is not settled yet, so it is a policy rather than rule code:
 * changing it, or adding a way of choosing people, never touches a rule, emitter or event.
 *
 * Settings still apply afterwards — this decides who is eligible, settings decide what an org or
 * the platform has switched off.
 */

type OrgFace = { orgId: string; portalType: PortalType };
type StrategyRepo = Pick<NotificationsRepository, 'listOrgMembers' | 'listOrgOwners'>;

/** Ways to pick members from an org's face. Add one here to make it available to the policy. */
const STRATEGIES = {
  allMembers: (face: OrgFace, repo: StrategyRepo) =>
    repo.listOrgMembers(face.orgId, face.portalType),
  owners: (face: OrgFace, repo: StrategyRepo) =>
    repo.listOrgOwners(face.orgId, face.portalType),
} satisfies Record<
  string,
  (face: OrgFace, repo: StrategyRepo) => Promise<RecipientContact[]>
>;

export type StrategyName = keyof typeof STRATEGIES;
type ChannelStrategies = { [C in Channel]?: StrategyName };

/**
 * Which strategy each channel uses. The most specific wins: the event, then its category, then
 * the default. v1 defaults: the inbox reaches everyone on the face, while email — noisier and
 * harder to take back — reaches only the owners, until who-gets-what is decided.
 */
export const RECIPIENT_POLICY: {
  default: { [C in Channel]: StrategyName };
  byCategory: Partial<Record<NotificationCategory, ChannelStrategies>>;
  byEvent: Partial<Record<NotificationEventType, ChannelStrategies>>;
} = {
  default: { inApp: 'allMembers', email: 'owners' },
  byCategory: {},
  byEvent: {},
};

const strategyFor = (
  channel: Channel,
  key: { category: NotificationCategory; eventType: NotificationEventType },
): StrategyName =>
  RECIPIENT_POLICY.byEvent[key.eventType]?.[channel] ??
  RECIPIENT_POLICY.byCategory[key.category]?.[channel] ??
  RECIPIENT_POLICY.default[channel];

const byMembership = (contacts: RecipientContact[]): RecipientContact[] => [
  ...new Map(contacts.map((c) => [c.membershipId, c])).values(),
];

/**
 * Turn a rule's audiences into the people each channel reaches. A named membership is delivered
 * as named on both channels; an RFQ audience becomes the vendor face of every vendor the RFQ
 * still reaches; every org face goes through the channel's strategy. Deduped by membership.
 */
export const selectRecipients = async (
  audiences: Audience[],
  key: { category: NotificationCategory; eventType: NotificationEventType },
  deps: ProcessorDeps,
  opts: { email: boolean },
): Promise<{ [C in Channel]: RecipientContact[] }> => {
  const rfqFaces = (
    await Promise.all(
      audiences.flatMap((a) =>
        a.kind === 'rfqRecipients' ? [deps.repo.listRfqVendorOrgIds(a.projectId)] : [],
      ),
    )
  )
    .flat()
    .map((orgId): OrgFace => ({ orgId, portalType: 'vendor' }));
  const faces: OrgFace[] = [
    ...audiences.flatMap((a) =>
      a.kind === 'org' ? [{ orgId: a.orgId, portalType: a.portalType }] : [],
    ),
    ...rfqFaces,
  ];
  const named = await deps.repo.findMembershipContacts(
    audiences.flatMap((a) => (a.kind === 'membership' ? [a.membershipId] : [])),
  );

  const forChannel = async (channel: Channel) => {
    const pick = STRATEGIES[strategyFor(channel, key)];
    const picked = await Promise.all(faces.map((face) => pick(face, deps.repo)));
    return byMembership([...named, ...picked.flat()]);
  };
  // An event whose rule sends no email needs no email recipients — skip their lookups.
  const [inApp, email] = await Promise.all([
    forChannel('inApp'),
    opts.email ? forChannel('email') : [],
  ]);
  return { inApp, email };
};
