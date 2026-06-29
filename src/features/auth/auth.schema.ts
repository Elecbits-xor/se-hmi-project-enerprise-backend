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
  // The signer's organization name. A new org is created and they become its owner.
  orgName: z.string().trim().min(1).max(200),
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
