# Agent notes

- NEVER run `git commit`, `git push` or otherwise alter git history/refs yourself. Leave all changes in the working tree
  for the user to review and commit. This applies to subagents too — do not instruct them to commit.
  Exception: only when the user explicitly asks for a commit in the current conversation.

- Breaking changes require the user's approval BEFORE implementation. When a task would change behaviour in
  a way that existing installations or integrations notice (definition in `RELEASING.md` → "Breaking changes":
  API/OpenAPI, webhooks, env vars/Helm values, data-altering migrations, changed defaults, permissions, CLI),
  stop, describe the impact and propose a non-breaking alternative (additive/opt-in/deprecation), and wait for
  an explicit decision. Approved breaking changes get a `**Breaking:**` changelog entry and an UPGRADING.md section.

- Package manager: pnpm (monorepo, Turborepo). Node 22.
- Dev DB/services: `pnpm db:up` (PostgreSQL on localhost:5432 and SeaweedFS on localhost:8333, user/password `app` for PostgreSQL).
- Server tests: `TEST_DATABASE_URL=postgres://app:app@localhost:5433/app_test pnpm test` (container `jtn-test-pg`; do not use the production PostgreSQL on port 5432).
- S3 integration tests: start SeaweedFS once with
  `docker run -d --name jtn-test-s3 -p 8333:8333 -v jtn-test-s3-data:/data -e AWS_ACCESS_KEY_ID=test-access-key -e AWS_SECRET_ACCESS_KEY=test-secret-key chrislusf/seaweedfs:4.54 server -dir=/data -volume.max=100 -filer -s3 -master.telemetry=false`
  then run `TEST_DATABASE_URL=postgres://app:app@localhost:5433/app_test TEST_S3_ENDPOINT=http://localhost:8333 pnpm test`.
- LDAP integration tests: start OpenLDAP once with
  `docker run -d --name jtn-test-ldap -p 3389:389 -e LDAP_ORGANISATION=Spolix -e LDAP_DOMAIN=spolix.test -e LDAP_ADMIN_PASSWORD=admin osixia/openldap:1.5.0`
  then run `TEST_DATABASE_URL=postgres://app:app@localhost:5433/app_test TEST_S3_ENDPOINT=http://localhost:8333 TEST_LDAP_URL=ldap://localhost:3389 pnpm test`.
- Verify before finishing: `pnpm lint && pnpm format:check && pnpm typecheck && pnpm test`.
- E2E: `pnpm e2e` (needs dev DB running). Locally without downloaded Playwright browsers use
  `PLAYWRIGHT_CHANNEL=chrome pnpm e2e` to run with the installed Google Chrome.
- After changing `apps/server/src/db/schema.ts` run `pnpm db:generate --name <short_name>`; never edit applied migrations.
- Ops CLI: `pnpm --filter @app/server cli backup|restore|reset-password|storage-migrate|storage-gc` (prod: `node dist/cli.js`). Helm chart: `deploy/helm/spolix`.
- Releases: publishing a GitHub Release (UI or `gh release create`) runs `.github/workflows/release.yml` — multi-arch
  image to ghcr.io; a plain `v*` tag push does not trigger it (checklist in `RELEASING.md`, upgrade notes in
  `UPGRADING.md`). The version is baked into the image via the `APP_VERSION` build-arg and reported by
  `/api/v1/health`; the admin update check lives in `apps/server/src/lib/update-check.ts`.
- Backup logic lives in `apps/server/src/lib/backup.ts` (transactional snapshot); cli is a thin wrapper.
  Migrations are serialized by a PostgreSQL advisory lock in `runMigrations`; `BACKUP_BEFORE_MIGRATION=true`
  writes a pre-migration backup at startup. Scheduled backups: `docker compose --profile backup up -d`.
- API errors are codes (`packages/shared/src/errors.ts`); every code must be translated in
  `packages/i18n/src/locales/*/errors.json` (enforced by a test). All UI strings go through i18n (en + ru).
- Pin exact dependency versions; prefer versions published at least 7 days ago.
