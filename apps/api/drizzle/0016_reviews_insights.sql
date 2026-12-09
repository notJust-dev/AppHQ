-- Review settings, saved replies, per-app reply instructions, review translations, and a
-- language for each organization and person. The two new organization tables get row-level
-- security like the others (see 0012); FORCE holds the policies to the table owner too. The
-- inbox's read state becomes to do / done: read_at is renamed done_at, its values kept (a read
-- review is a done one), and a review already answered is done. Every organization starts in
-- English, people with no language of their own.
CREATE TABLE "reply_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reply_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "review_settings" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"reply_instructions" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "review_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "reply_instructions" text;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "language" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "source_language" text;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "translations" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "language" text;--> statement-breakpoint
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_settings" ADD CONSTRAINT "review_settings_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reply_templates_org_idx" ON "reply_templates" USING btree ("organization_id");--> statement-breakpoint
CREATE POLICY "reply_templates_organization" ON "reply_templates" AS PERMISSIVE FOR ALL TO public USING (organization_id = (select nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (select nullif(current_setting('app.organization_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "review_settings_organization" ON "review_settings" AS PERMISSIVE FOR ALL TO public USING (organization_id = (select nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (select nullif(current_setting('app.organization_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "reply_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "review_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "reviews" RENAME COLUMN "read_at" TO "done_at";--> statement-breakpoint
UPDATE "reviews" SET "done_at" = now() WHERE "reply" IS NOT NULL AND "done_at" IS NULL;