import type {
  BoxBuildRequirementQueryAction,
  BoxBuildRequirementQueryEventType,
  BoxBuildRequirementQueryKind,
  BoxBuildRequirementQueryStatus,
} from '../../shared/constants/constants.js';

/**
 * The requirement query state machine, as pure functions: which move Elecbits may make from
 * which status, and what the customer may still answer. No I/O — the service applies these
 * under the row lock, so the rule and the write cannot be split by a concurrent change.
 *
 *   open ──answer──▶ answered ──resolve──▶ resolved
 *    │  ◀──reopen───┘  ▲                     │
 *    │                 └──────reopen─────────┘
 *    └──withdraw──▶ withdrawn ──reopen──▶ open        (answered may be withdrawn too)
 *
 * Resolving an `open` question is allowed: Elecbits may settle a gap itself ("found it in the
 * BOM after all") without making the customer answer. Answering is the customer's move and is
 * not an action here.
 */

const TRANSITIONS: Record<
  BoxBuildRequirementQueryAction,
  { from: readonly BoxBuildRequirementQueryStatus[]; to: BoxBuildRequirementQueryStatus }
> = {
  resolve: { from: ['open', 'answered'], to: 'resolved' },
  // From withdrawn as well, so a question taken back by mistake is not lost for good.
  reopen: { from: ['answered', 'resolved', 'withdrawn'], to: 'open' },
  withdraw: { from: ['open', 'answered'], to: 'withdrawn' },
};

/**
 * A slot note is the customer's own statement, not something Elecbits asked, so there is
 * nothing to withdraw: Elecbits either accepts it (resolve) or sends it back (reopen).
 */
const SLOT_NOTE_ACTIONS: readonly BoxBuildRequirementQueryAction[] = [
  'resolve',
  'reopen',
];

/** The status `action` moves a query to, or null when the move is not allowed from here. */
export const nextQueryStatus = (
  kind: BoxBuildRequirementQueryKind,
  status: BoxBuildRequirementQueryStatus,
  action: BoxBuildRequirementQueryAction,
): BoxBuildRequirementQueryStatus | null => {
  if (kind === 'slot_note' && !SLOT_NOTE_ACTIONS.includes(action)) return null;
  const transition = TRANSITIONS[action];
  return transition.from.includes(status) ? transition.to : null;
};

/** Whether the customer can no longer answer: Elecbits has accepted it or taken it back. */
export const isQueryClosed = (status: BoxBuildRequirementQueryStatus): boolean =>
  status === 'resolved' || status === 'withdrawn';

/** The history line each action writes. */
export const QUERY_ACTION_EVENTS: Record<
  BoxBuildRequirementQueryAction,
  BoxBuildRequirementQueryEventType
> = {
  resolve: 'resolved',
  reopen: 'reopened',
  withdraw: 'withdrawn',
};
