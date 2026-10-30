import type {
  BoxBuildCostingEventKind,
  BoxBuildCostingStage,
} from '../../shared/constants/constants.js';

/**
 * The costing sheet stage machine, as pure functions: which move is allowed from which stage and
 * where it lands. No I/O — the service applies these under the sheet's row lock, so the rule and
 * the write cannot be split by a concurrent change.
 *
 *   calculation ──submit──▶ checking ──approve──▶ checked ──send──▶ sent
 *        ▲                    │                     │               │ ▲
 *        └──────sendBack──────┘                     │               │ └─send (re-send)
 *        └─────────────────reopen (revision + 1)────┴───────────────┘
 *                                                   ▲               │
 *                                                   └────unsend─────┘
 *
 * Only `calculation` is editable. `reopen` starts a new revision; `sendBack` does not, because
 * nothing was approved. `unsend` is a sheet a later send left out of the customer's quote.
 */

export type CostingTransition =
  | 'submit'
  | 'approve'
  | 'sendBack'
  | 'reopen'
  | 'send'
  | 'unsend';

const TRANSITIONS: Record<
  CostingTransition,
  { from: readonly BoxBuildCostingStage[]; to: BoxBuildCostingStage }
> = {
  submit: { from: ['calculation'], to: 'checking' },
  approve: { from: ['checking'], to: 'checked' },
  sendBack: { from: ['checking'], to: 'calculation' },
  reopen: { from: ['checking', 'checked', 'sent'], to: 'calculation' },
  send: { from: ['checked', 'sent'], to: 'sent' },
  unsend: { from: ['sent'], to: 'checked' },
};

/** The stage `transition` moves a sheet to, or null when it is not allowed from `stage`. */
export const nextCostingStage = (
  stage: BoxBuildCostingStage,
  transition: CostingTransition,
): BoxBuildCostingStage | null => {
  const rule = TRANSITIONS[transition];
  return rule.from.includes(stage) ? rule.to : null;
};

/** The stages a transition may start from — what a refusal tells the client. */
export const allowedFrom = (
  transition: CostingTransition,
): readonly BoxBuildCostingStage[] => TRANSITIONS[transition].from;

/** The workbook can be changed only while it is being calculated. */
export const isCostingEditable = (stage: BoxBuildCostingStage): boolean =>
  stage === 'calculation';

/** A sheet can be deleted only while it is being calculated and if it has never been in a quote
 *  the customer received — that sheet is the record of what they were quoted. */
export const isCostingDeletable = (sheet: {
  stage: BoxBuildCostingStage;
  sentRevision: number | null;
}): boolean => sheet.stage === 'calculation' && sheet.sentRevision === null;

/** The history line each transition writes. */
export const TRANSITION_EVENTS: Record<CostingTransition, BoxBuildCostingEventKind> = {
  submit: 'submitted',
  approve: 'checkApproved',
  sendBack: 'checkSentBack',
  reopen: 'reopened',
  send: 'sent',
  unsend: 'unsent',
};
