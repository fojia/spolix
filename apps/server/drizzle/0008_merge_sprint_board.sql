-- Merge the dedicated sprint board into the single mode-aware board view.
-- Scrum projects get the active-sprint-scoped board; kanban keeps all work.
-- The board query/display is only rewritten while it still holds the
-- untouched kanban defaults (admins may have customized it).

DELETE FROM "views" WHERE "system_key" = 'sprint-board';
--> statement-breakpoint

UPDATE "views" v
SET "query" = '{"filter":{"and":[{"field":"level","op":"neq","value":"subtask"},{"field":"sprint","op":"eq","value":"@active"}]},"groupBy":"status","sort":[{"field":"rank","dir":"asc"}]}'::jsonb,
    "display" = '{"properties":["type","priority","assignee","estimate"],"showEmptyGroups":true}'::jsonb
FROM "projects" p
WHERE v."project_id" = p."id"
  AND v."system_key" = 'board'
  AND p."features" ->> 'sprints' = 'true'
  AND v."query" = '{"filter":{"and":[{"field":"level","op":"neq","value":"subtask"},{"or":[{"field":"statusCategory","op":"neq","value":"done"},{"field":"completedAt","op":"gt","value":"-14d"}]}]},"groupBy":"status","sort":[{"field":"rank","dir":"asc"}]}'::jsonb
  AND v."display" = '{"properties":["type","priority","assignee","labels"],"showEmptyGroups":true}'::jsonb;
