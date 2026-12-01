ALTER TABLE "documents" ADD COLUMN "task_total" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "task_done" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Backfill checklist counters. `strict` matters: `lax $.**` visits array elements twice.
UPDATE "documents" SET
  "task_total" = jsonb_array_length(jsonb_path_query_array("content", 'strict $.** ? (@.type == "taskItem")')),
  "task_done" = jsonb_array_length(jsonb_path_query_array("content", 'strict $.** ? (@.type == "taskItem" && @.attrs.checked == true)'))
WHERE jsonb_path_exists("content", 'strict $.** ? (@.type == "taskItem")');
