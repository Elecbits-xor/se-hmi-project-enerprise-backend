import createError from 'http-errors';
import { z } from 'zod';

/**
 * Request validation for the auth routes (Zod). Keep this separate from the DB
 * table definitions in src/db/schema — this validates HTTP input, nothing more.
 */

export const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  // Cognito enforces the real policy; this is a cheap first gate.
  password: z.string().min(8).max(256),
  // Required: the pool mandates given_name, which we derive from this.
  fullName: z.string().trim().min(1).max(200),
});

export const confirmSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  code: z.string().trim().min(1).max(64),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(256),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type ConfirmInput = z.infer<typeof confirmSchema>;
export type LoginInput = z.infer<typeof loginSchema>;

/**
 * Validate a request body against a schema, throwing a 400 (which the central
 * errorHandler turns into the standard error response) on failure. Returns the
 * typed, parsed value on success.
 */
export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    const message = result.error.issues
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ');
    throw createError(400, message || 'Invalid request body');
  }
  return result.data;
}
