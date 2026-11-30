-- Daily numbers can record the connected account they were read through, so the social sources
-- store one row per account instead of one summed row per app (see metric_daily in
-- src/db/schema.ts). A primary key can't hold a null, so the key becomes two unique indexes: one
-- for rows without an account, one for rows with one. The primary key becomes a surrogate `id`,
-- given to every existing row here, since replication and hosting moves need a primary key.
ALTER TABLE "metric_daily" DROP CONSTRAINT "metric_daily_organization_id_app_id_date_source_metric_dimension_pk";--> statement-breakpoint
ALTER TABLE "metric_daily" ADD COLUMN "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "metric_daily" ADD COLUMN "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "metric_daily" ADD CONSTRAINT "metric_daily_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Existing social rows: where an app has exactly one account of a source, its rows for that
-- source are that account's. Where it has several, a row is their sum and can't be split, so it
-- stays without an account until a sync writes the same day per account and replaces it.
-- Row-level security would hide every row here (no organization is set), so FORCE is off for the
-- tables this reads and writes, and back on below, in this same transaction.
ALTER TABLE "metric_daily" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assets" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "metric_daily" SET "connection_id" = "single"."connection_id"
FROM (
	SELECT "organization_id", "app_id", "kind", (array_agg("connection_id"))[1] AS "connection_id"
	FROM "assets"
	WHERE "app_id" IS NOT NULL AND "kind" IN ('youtube_channel', 'tiktok_account', 'facebook_page', 'instagram_account')
	GROUP BY "organization_id", "app_id", "kind"
	HAVING count(*) = 1 AND count("connection_id") = 1
) AS "single"
WHERE "metric_daily"."organization_id" = "single"."organization_id"
	AND "metric_daily"."app_id" = "single"."app_id"
	AND "metric_daily"."source" = CASE "single"."kind"
		WHEN 'youtube_channel' THEN 'youtube'
		WHEN 'tiktok_account' THEN 'tiktok'
		WHEN 'facebook_page' THEN 'facebook'
		WHEN 'instagram_account' THEN 'instagram'
	END;--> statement-breakpoint
ALTER TABLE "metric_daily" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "metric_daily_combined_idx" ON "metric_daily" USING btree ("organization_id","app_id","date","source","metric","dimension") WHERE connection_id is null;--> statement-breakpoint
CREATE UNIQUE INDEX "metric_daily_account_idx" ON "metric_daily" USING btree ("connection_id","organization_id","app_id","date","source","metric","dimension") WHERE connection_id is not null;--> statement-breakpoint
ALTER POLICY "metric_daily_organization" ON "metric_daily" TO public USING (organization_id = (select nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (select nullif(current_setting('app.organization_id', true), '')::uuid) and app_id in (select id from apps) and (connection_id is null or connection_id in (select id from connections)));
