-- The tokens Google and GitHub returned at sign-in were stored, encrypted, though nothing ever
-- used them; new sign-ins store none (see src/auth/auth.ts). This deletes the ones already
-- stored. The rows stay: their provider and provider account id are what link a person to how
-- they sign in. `account` has no row-level security, and nothing is revoked at the provider.
UPDATE "account" SET
  "access_token" = NULL,
  "refresh_token" = NULL,
  "id_token" = NULL,
  "access_token_expires_at" = NULL,
  "refresh_token_expires_at" = NULL
WHERE "access_token" IS NOT NULL
  OR "refresh_token" IS NOT NULL
  OR "id_token" IS NOT NULL
  OR "access_token_expires_at" IS NOT NULL
  OR "refresh_token_expires_at" IS NOT NULL;
