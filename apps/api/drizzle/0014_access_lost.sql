-- When AppHQ first found a connected account's access gone, so a YouTube channel's data can be
-- deleted a fixed time after it, and when its owners were told (see connections in
-- src/db/schema.ts).
ALTER TABLE "connections" ADD COLUMN "access_lost_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "lost_notice_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "deletion_notice_sent_at" timestamp with time zone;--> statement-breakpoint
-- Accounts that have already lost access count from now: when it was first found is not known,
-- and an older moment could delete a channel's data before anyone is told. Row-level security
-- would hide every row here (no organization is set), so FORCE is off for this table and back on
-- below, in this same transaction.
ALTER TABLE "connections" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "connections" SET "access_lost_at" = now() WHERE "status" = 'needs_reauth';--> statement-breakpoint
ALTER TABLE "connections" FORCE ROW LEVEL SECURITY;
