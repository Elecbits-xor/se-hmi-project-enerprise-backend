import type { NotificationsRepository } from './notifications.repository.js';
import type {
  Channel,
  ChannelStrategies,
  Counterparty,
  EventActor,
  OrgFace,
  ProcessorDeps,
  RecipientContact,
  RecipientStrategy,
} from './notifications.types.js';

/**
 * The recipient strategies — the one place that decides WHO receives an event, per channel.
 * Rules only state the event's counterparties (the org(s) on the other side of the actor); each
 * strategy picks members from those, or from the actor's own org. Which strategies an event uses
 * comes from the catalogue, so changing who receives it never touches a rule, emitter or event.
 *
 * Settings still apply afterwards — this decides who is eligible, settings decide what an org or
 * the platform has switched off.
 */

type StrategyRepo = Pick<NotificationsRepository, 'listOrgMembers' | 'listOrgOwners'>;

/** The orgs a strategy can pick from, once the counterparties are resolved to faces. */
interface Parties {
  myOrg: OrgFace;
  counterparties: OrgFace[];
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
};

const byMembership = (contacts: RecipientContact[]): RecipientContact[] => [
  ...new Map(contacts.map((c) => [c.membershipId, c])).values(),
];

/**
 * Turn an event's counterparties into the people each channel reaches: an RFQ counterparty
 * becomes the vendor face of every vendor the RFQ still reaches, then each channel runs its
 * strategies and combines what they pick, deduplicated by membership. The actor is not removed
 * here — the processor does that for every event.
 */
export const selectRecipients = async (
  actor: EventActor,
  counterparties: Counterparty[],
  strategies: ChannelStrategies,
  deps: ProcessorDeps,
): Promise<{ [C in Channel]: RecipientContact[] }> => {
  const rfqFaces = (
    await Promise.all(
      counterparties.flatMap((c) =>
        c.kind === 'rfqRecipients' ? [deps.repo.listRfqVendorOrgIds(c.projectId)] : [],
      ),
    )
  )
    .flat()
    .map((orgId): OrgFace => ({ orgId, portalType: 'vendor' }));
  const parties: Parties = {
    myOrg: { orgId: actor.orgId, portalType: actor.portalType },
    counterparties: [
      ...counterparties.flatMap((c) =>
        c.kind === 'org' ? [{ orgId: c.orgId, portalType: c.portalType }] : [],
      ),
      ...rfqFaces,
    ],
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
