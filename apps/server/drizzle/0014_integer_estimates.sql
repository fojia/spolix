ALTER TABLE "issues" ALTER COLUMN "estimate" SET DATA TYPE integer USING ceil("estimate")::integer;
