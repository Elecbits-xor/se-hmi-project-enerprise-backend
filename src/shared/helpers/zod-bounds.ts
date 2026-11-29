import { z } from '../zod.js';

/**
 * Schemas for a body that is a whole document saved in one request (a costing sheet, an assembly
 * SOP), where what parsing it costs matters as much as what it accepts.
 *
 * Zod parses every item of an array before it checks the array's length, and reports each missing
 * key of an object as its own issue. So a body of empty `{}`s buys one issue per key per item for
 * three bytes each: megabytes of them cost seconds and gigabytes before any bound refuses them.
 * These check the cheap structural fact first — a list's length, an object's keys — and refuse on
 * it before any item or value is parsed. Input that passes parses exactly as the plain schema
 * would, and the OpenAPI document shows the plain schema.
 */

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `z.array(item).max(max)`, refusing a longer array before parsing any of its items. */
export const boundedArray = <T extends z.ZodType>(item: T, max: number) =>
  z.preprocess((value, ctx) => {
    if (Array.isArray(value) && value.length > max) {
      ctx.addIssue({
        code: 'too_big',
        origin: 'array',
        maximum: max,
        inclusive: true,
        input: value,
      });
      return z.NEVER;
    }
    return value;
  }, z.array(item).max(max));

/** `z.record(key, value)` holding at most `max` entries, counted before any entry is parsed. */
export const boundedRecord = <V extends z.ZodType>(
  key: z.ZodString,
  value: V,
  max: number,
) =>
  z.preprocess(
    (input, ctx) => {
      if (isPlainObject(input) && Object.keys(input).length > max) {
        ctx.addIssue({
          code: 'custom',
          input,
          message: `Too big: expected at most ${max} entries`,
        });
        return z.NEVER;
      }
      return input;
    },
    z.record(key, value),
  );

const requiredKeysOf = (shape: Record<string, z.ZodType>): string[] =>
  Object.keys(shape).filter((key) => !shape[key]?.isOptional());

/** The keys of `required` that `value` lacks, as ONE issue; false when it lacks none. */
const reportMissingKeys = (
  value: Record<string, unknown>,
  required: readonly string[],
  ctx: z.RefinementCtx,
): boolean => {
  const missing = required.filter((key) => !Object.hasOwn(value, key));
  if (missing.length === 0) return false;
  ctx.addIssue({
    code: 'custom',
    input: value,
    message: `missing ${missing.join(', ')}`,
  });
  return true;
};

/**
 * `z.object(shape).strict()` that reports the required keys an object lacks as ONE issue, before
 * any value is parsed: an empty `{}` is one problem ("missing id, phase, …"), not one per key.
 */
export const completeObject = <S extends Record<string, z.ZodType>>(shape: S) => {
  const required = requiredKeysOf(shape);
  return z.preprocess(
    (value, ctx) =>
      isPlainObject(value) && reportMissingKeys(value, required, ctx) ? z.NEVER : value,
    z.object(shape).strict(),
  );
};

/**
 * `z.discriminatedUnion(key, options)` that, as `completeObject` does, reports the keys the chosen
 * option requires and the object lacks as ONE issue before any value is parsed. The options are
 * strict objects (refinements allowed): their shapes name the keys, and their literal `key` is
 * what picks one, which a `completeObject` cannot offer the union.
 */
export const completeDiscriminatedUnion = <
  const Options extends readonly [z.ZodObject, ...z.ZodObject[]],
>(
  key: string,
  options: Options,
) => {
  const required = new Map<unknown, string[]>();
  for (const option of options) {
    for (const value of option._zod.propValues?.[key] ?? []) {
      required.set(value, requiredKeysOf(option.shape));
    }
  }
  return z.preprocess(
    (value, ctx) => {
      if (!isPlainObject(value)) return value;
      const keys = required.get(value[key]);
      return keys && reportMissingKeys(value, keys, ctx) ? z.NEVER : value;
    },
    z.discriminatedUnion(key, options),
  );
};
