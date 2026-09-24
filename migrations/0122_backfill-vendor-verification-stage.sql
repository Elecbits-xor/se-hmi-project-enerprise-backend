-- Give every existing vendor profile the stage its data already implies.
--
-- 0121 added `verification_stage` defaulting to `not_submitted`. A profile row is only ever
-- created by the vendor sending the onboarding form, so every existing row has been submitted:
-- one the platform already approved is `verified`, the rest are waiting on review.
--
-- Hand-written because drizzle-kit generates schema diffs, not data changes. Idempotent: it
-- touches only rows still on the column default.
UPDATE "vendor_profiles"
SET "verification_stage" = CASE WHEN "vendor_verified" THEN 'verified' ELSE 'submitted' END::"vendor_verification_stage"
WHERE "verification_stage" = 'not_submitted';
