-- Spolix palette: move statuses and issue types that still carry the old template defaults
-- to the new defaults. Customized rows (different color/icon) are left untouched.
UPDATE "statuses" SET "color" = '#78716c' WHERE lower("color") = '#64748b' AND "category" = 'todo';--> statement-breakpoint
UPDATE "statuses" SET "color" = '#d97706' WHERE lower("color") = '#3b82f6' AND "category" = 'in_progress';--> statement-breakpoint
UPDATE "statuses" SET "color" = '#8b5cf6' WHERE lower("color") = '#a855f7' AND "category" = 'in_progress';--> statement-breakpoint
UPDATE "statuses" SET "color" = '#16a34a' WHERE lower("color") = '#22c55e' AND "category" = 'done';--> statement-breakpoint
UPDATE "issue_types" SET "icon" = 'square', "color" = '#78716c' WHERE "icon" = 'circle-check' AND lower("color") = '#0f766e';--> statement-breakpoint
UPDATE "issue_types" SET "color" = '#78716c' WHERE "icon" = 'bug' AND lower("color") = '#dc2626';--> statement-breakpoint
UPDATE "issue_types" SET "color" = '#78716c' WHERE "icon" = 'layers' AND lower("color") = '#b45309';--> statement-breakpoint
UPDATE "issue_types" SET "color" = '#78716c' WHERE "icon" = 'corner-down-right' AND lower("color") = '#64748b';
