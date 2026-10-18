import { logger } from '../../config/logger.js';
import type { NotifyInput } from './events/index.js';
import { notifier as defaultNotifier, type Notifier } from './notify.js';

/**
 * withNotifications — how a feature's service emits notification events WITHOUT the service
 * knowing about them. The composition root wraps the service with that module's event map
 * (`emitters/<module>.emitter.ts`); every mapped method then, after it succeeds, has its result
 * turned into event(s) and published through `notify()`.
 *
 *  - A method that throws emits nothing: the error propagates untouched, so a rejected or stale
 *    transition is never announced.
 *  - The event is built from the method's arguments and result only — no extra reads — so it
 *    describes exactly what the caller was returned.
 *  - Neither a faulty mapper nor a failed publish can fail the call: the action has already
 *    happened, and reporting it as failed would be wrong. Both are logged instead.
 *
 * Only calls made THROUGH the wrapped object are seen; a service calling its own methods
 * internally does not emit. Code with no service method to hang an event on (workers, webhooks)
 * calls `notify()` directly.
 */

/** Turns one method's (arguments, result) into its event(s); `null` when the call emits none. */
type MethodEvents<F> = F extends (...args: infer A) => Promise<infer R>
  ? (args: A, result: R) => NotifyInput | readonly NotifyInput[] | null
  : never;

/** Which of a service's methods emit, and what. Typed against the service, so renaming a method
 *  or changing what it returns fails to compile here. */
export type EventMap<S> = { [K in keyof S]?: MethodEvents<S[K]> };

type AnyAsyncMethod = (...args: unknown[]) => Promise<unknown>;
type AnyMapper = (
  args: unknown[],
  result: unknown,
) => NotifyInput | readonly NotifyInput[] | null;

export const withNotifications = <S extends object>(
  service: S,
  events: EventMap<S>,
  deps: { notifier: Notifier } = { notifier: defaultNotifier },
): S => {
  const wrapped: Record<string, unknown> = { ...(service as Record<string, unknown>) };

  for (const [method, toEvents] of Object.entries(events)) {
    const original = wrapped[method];
    if (typeof original !== 'function' || typeof toEvents !== 'function') continue;
    // Entries of a mapped type come back untyped; EventMap<S> already tied each mapper to its
    // method's own arguments and result, which is what makes these casts safe.
    const call = original as AnyAsyncMethod;
    const build = toEvents as AnyMapper;

    wrapped[method] = async (...args: unknown[]) => {
      const result = await call(...args);

      let built: NotifyInput | readonly NotifyInput[] | null;
      try {
        built = build(args, result);
      } catch (err) {
        logger.error({ err, method }, 'Notification emitter failed');
        return result;
      }

      const toPublish = ([] as NotifyInput[]).concat(built ?? []);
      // notify() never throws, so one event can't stop the others.
      await Promise.all(toPublish.map((event) => deps.notifier.notify(event)));
      return result;
    };
  }

  // Same keys and signatures as `service` — only the mapped methods' bodies were replaced.
  return wrapped as S;
};
