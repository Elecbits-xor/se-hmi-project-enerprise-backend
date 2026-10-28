import { SETTING_ANY } from './notifications.constants.js';
import type { Channels, SettingKey, SettingSwitch } from './notifications.types.js';

/**
 * Which channels a notification may go out on, given the settings rows that might apply to it —
 * the one place the settings rule is written, so `notify()`, the processor and the settings API
 * can never disagree (docs/44).
 *
 * The rule is an intersection: a row applies when its category matches and its event type and
 * scope are each the notification's own or '*', and a channel is on only if EVERY applying row
 * leaves it on. No row means on. Settings only switch off — email is also capped by the rule's
 * `sendEmail` — and a mandatory event ignores them entirely.
 *
 * A notification whose scope is '*' (unscoped, or its scope couldn't be resolved) is matched
 * only by '*' rows: a "fabrication only" row can't apply to something not known to be
 * fabrication. Pure, so it can be exercised with plain arrays.
 */

const applies = (row: SettingSwitch, key: SettingKey): boolean =>
  row.category === key.category &&
  (row.eventType === SETTING_ANY || row.eventType === key.eventType) &&
  (row.scope === SETTING_ANY || row.scope === key.scope);

export const effectiveChannels = (
  rows: readonly SettingSwitch[],
  key: SettingKey,
  opts: { mandatory: boolean; sendEmail: boolean },
): Channels => {
  if (opts.mandatory) return { inApp: true, email: opts.sendEmail };
  const applying = rows.filter((row) => applies(row, key));
  return {
    inApp: applying.every((row) => row.inAppEnabled),
    email: opts.sendEmail && applying.every((row) => row.emailEnabled),
  };
};
