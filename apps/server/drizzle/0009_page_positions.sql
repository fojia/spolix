ALTER TABLE "pages" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE "pages" p SET "position" = ranked.rn - 1 FROM (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "project_id", "parent_id" ORDER BY "created_at", "id") AS rn
  FROM "pages"
) ranked WHERE p."id" = ranked."id";
