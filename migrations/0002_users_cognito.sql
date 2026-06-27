-- =============================================================================
-- 0002_users_cognito — link users to their AWS Cognito identity.
--
-- Cognito owns authentication; `users` stays the global human record keyed by
-- email, now also carrying the Cognito subject (`sub`) so a verified token maps
-- to exactly one row. `password_hash` is left in place but unused (Cognito holds
-- the credential).
-- =============================================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS cognito_sub text UNIQUE;
