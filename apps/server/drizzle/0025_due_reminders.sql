CREATE TABLE "due_reminders" (
	"issue_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"due_date" date NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "email_notifications" SET DEFAULT '{"mention":true,"comment":true,"assigned":true,"issueUpdated":false,"due":true}'::jsonb;--> statement-breakpoint
ALTER TABLE "due_reminders" ADD CONSTRAINT "due_reminders_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "due_reminders_unique" ON "due_reminders" USING btree ("issue_id","kind","due_date");--> statement-breakpoint
UPDATE "users" SET "email_notifications" = "email_notifications" || '{"due":true}'::jsonb WHERE NOT "email_notifications" ? 'due';
