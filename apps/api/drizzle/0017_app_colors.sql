-- Each app gets a colour of its own for charts that split a number by app, stored by name (see
-- src/assets/colors.ts). Existing apps are dealt one here: shuffled within each organization, so
-- none repeats there before all eight are in use. The portfolio is no single app and has none.
ALTER TABLE "apps" ADD COLUMN "color" text;--> statement-breakpoint
-- Row-level security would hide every row here (no organization is set), so FORCE is off for
-- the update and back on below, in this same transaction.
ALTER TABLE "apps" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "apps" SET "color" = (array['blue', 'brown', 'teal', 'yellow', 'pink', 'green', 'purple', 'red'])[1 + ("dealt"."place" - 1) % 8]
FROM (
	SELECT "id", row_number() OVER (PARTITION BY "organization_id" ORDER BY random()) AS "place"
	FROM "apps"
	WHERE "kind" <> 'portfolio'
) AS "dealt"
WHERE "apps"."id" = "dealt"."id";--> statement-breakpoint
ALTER TABLE "apps" FORCE ROW LEVEL SECURITY;
