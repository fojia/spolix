ALTER TABLE "automation_rules" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "automation_rules" ADD COLUMN "last_error_at" timestamp with time zone;