ALTER TABLE "activity" ADD COLUMN "via" text;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "agent" boolean DEFAULT false NOT NULL;