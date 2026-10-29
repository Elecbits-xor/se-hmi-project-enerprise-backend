import { SETTING_ANY } from './notifications.constants.js';
import type {
  Channels,
  OrgSwitch,
  SettingKey,
  SettingSwitch,
} from './notifications.types.js';

/**
 * Which channels a notification may go out on, given the settings rows that might apply to it —
 * the one place the settings rule is written, so `notify()`, the processor and the settings API
 * can never disagree (docs/44).
 *
 * The rule is an intersection. A platform row applies when its category matches and its event
 * type is the notification's own or '*'; the recipient's org switch, when given, applies to every
 * event. A channel is on only if EVERY applying switch leaves it on, and no row means on.
 * Settings only switch off — email is also capped by the rule's `sendEmail` — and a mandatory
 * event ignores them entirely. Pure, so it can be exercised with plain arrays.
 */

const applies = (row: SettingSwitch, key: SettingKey): boolean =>
  row.category === key.category &&
  (row.eventType === SETTING_ANY || row.eventType === key.eventType);

export const effectiveChannels = (
  rows: readonly SettingSwitch[],
  key: SettingKey,
  opts: { mandatory: boolean; sendEmail: boolean; org?: OrgSwitch },
): Channels => {
  if (opts.mandatory) return { inApp: true, email: opts.sendEmail };
  const applying = rows.filter((row) => applies(row, key));
  return {
    inApp: (opts.org?.inAppEnabled ?? true) && applying.every((row) => row.inAppEnabled),
    email:
      opts.sendEmail &&
      (opts.org?.emailEnabled ?? true) &&
      applying.every((row) => row.emailEnabled),
  };
};
