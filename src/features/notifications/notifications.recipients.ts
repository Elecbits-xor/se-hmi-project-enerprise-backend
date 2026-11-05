import type { NotificationsRepository } from './notifications.repository.js';
import type {
  CatalogueEntry,
  Channel,
  ChannelStrategies,
  Counterparty,
  EventActor,
  OrgFace,
  Participants,
  ProcessorDeps,
  RecipientContact,
  RecipientPolicy,
  RecipientStrategy,
} from './notifications.types.js';

/**
 * The recipient strategies — the one place that decides WHO receives an event, per channel.
 * Rules only state the event's counterparties (the org(s) on the other side of the actor); each
 * strategy picks members from those or from the actor's own org — everyone, the owner, or the
 * participants the rule recorded on the event's record. Which strategies an event uses
 * comes from the catalogue, so changing who receives it never touches a rule, emitter or event.
 *
 * Settings still apply afterwards — this decides who is eligible, settings decide what an org or
 * the platform has switched off.
 */

type StrategyRepo = Pick<
  NotificationsRepository,
  'listOrgMembers' | 'listOrgOwners' | 'listActiveContacts'
>;

/** What a strategy can pick from: the orgs, once the counterparties are resolved to faces, the
 *  people the rule recorded on the event's record, the member it is about, and the actor. */
interface Parties {
  myOrg: OrgFace;
  counterparties: OrgFace[];
  participants: Participants;
  subject: string | null;
  actorMembershipId: string;
}

const everyone = (faces: OrgFace[], repo: StrategyRepo) =>
  Promise.all(faces.map((f) => repo.listOrgMembers(f.orgId, f.portalType)));
const owners = (faces: OrgFace[], repo: StrategyRepo) =>
  Promise.all(faces.map((f) => repo.listOrgOwners(f.orgId, f.portalType)));

const STRATEGIES: {
  [S in RecipientStrategy]: (
    parties: Parties,
    repo: StrategyRepo,
  ) => Promise<RecipientContact[][]>;
} = {
  'counterparty.everyone': (p, repo) => everyone(p.counterparties, repo),
  'counterparty.owner': (p, repo) => owners(p.counterparties, repo),
  'myOrg.everyone': (p, repo) => everyone([p.myOrg], repo),
  'myOrg.owner': (p, repo) => owners([p.myOrg], repo),
  // No fallback: an event whose record names nobody reaches nobody through these, so the
  // platform pairs them with another strategy when it wants someone told regardless.
  'counterparty.participants': async (p, repo) => [
    await repo.listActiveContacts(p.participants.counterparty ?? [], p.counterparties),
  ],
  'myOrg.participants': async (p, repo) => [
    await repo.listActiveContacts(p.participants.myOrg ?? [], [p.myOrg]),
  ],
  // The member an event is about belongs to the org that acted on them — an assignee, a member
  // whose access changed — so the subject is checked against the actor's own face.
  subject: async (p, repo) => [
    await repo.listActiveContacts(p.subject ? [p.subject] : [], [p.myOrg]),
  ],
  // The only strategy that reaches the actor; the processor keeps them on a channel that uses it.
  self: async (p, repo) => [
    await repo.listActiveContacts([p.actorMembershipId], [p.myOrg]),
  ],
};

/**
 * The strategies each channel actually uses: the platform's stored choice where it made one, else the
 * catalogue default. A stored list naming a strategy the event doesn't support — removed from the
 * code, or no longer offered for this event — falls back to the default for that whole channel
 * rather than running half a choice; `stale` reports it so the caller can log it. The platform
 * API refuses such a list on write, so only a row left behind by a code change gets here.
 */
export const strategiesFor = (
  recipients: CatalogueEntry['recipients'],
  policy: RecipientPolicy | undefined,
): { strategies: ChannelStrategies; stale: Channel[] } => {
  const supported: readonly string[] = recipients.supported;
  const stale: Channel[] = [];
  const pick = (channel: Channel, stored: string[] | null | undefined) => {
    if (!stored) return recipients.defaults[channel];
    if (stored.length > 0 && stored.every((s) => supported.includes(s))) {
      return stored as RecipientStrategy[];
    }
    stale.push(channel);
    return recipients.defaults[channel];
  };
  return {
    strategies: {
      inApp: pick('inApp', policy?.inAppStrategies),
      email: pick('email', policy?.emailStrategies),
    },
    stale,
  };
};

const byMembership = (contacts: RecipientContact[]): RecipientContact[] => [
  ...new Map(contacts.map((c) => [c.membershipId, c])).values(),
];

/**
 * Turn an event's facts into the people each channel reaches: an RFQ counterparty becomes the
 * vendor face of every vendor the RFQ still reaches, then each channel runs its strategies and
 * combines what they pick, deduplicated by membership. The actor is not removed here — the
 * processor does that, except on a channel that uses `self`.
 */
export const selectRecipients = async (
  actor: EventActor,
  counterparties: Counterparty[],
  participants: Participants,
  subject: string | null,
  strategies: ChannelStrategies,
  deps: ProcessorDeps,
): Promise<{ [C in Channel]: RecipientContact[] }> => {
  const rfqOrgIds = await Promise.all(
    counterparties.flatMap((c) =>
      c.kind === 'rfqRecipients' ? [deps.repo.listRfqVendorOrgIds(c.projectId)] : [],
    ),
  );
  const parties: Parties = {
    myOrg: { orgId: actor.orgId, portalType: actor.portalType },
    counterparties: [
      ...counterparties.flatMap((c) =>
        c.kind === 'org' ? [{ orgId: c.orgId, portalType: c.portalType }] : [],
      ),
      ...rfqOrgIds.flat().map((orgId): OrgFace => ({ orgId, portalType: 'vendor' })),
    ],
    participants,
    subject,
    actorMembershipId: actor.membershipId,
  };

  const forChannel = async (channel: Channel) => {
    const picked = await Promise.all(
      strategies[channel].map((s) => STRATEGIES[s](parties, deps.repo)),
    );
    return byMembership(picked.flat(2));
  };
  const [inApp, email] = await Promise.all([forChannel('inApp'), forChannel('email')]);
  return { inApp, email };
};
