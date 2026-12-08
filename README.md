# Spolix

[![CI](https://github.com/fojia/spolix/actions/workflows/ci.yml/badge.svg)](https://github.com/fojia/spolix/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

Independent, self-hosted work management for small teams: issues, boards, sprints and documents in one application. Licensed under AGPL-3.0.

Spolix is software you run yourself: there is no SaaS and no telemetry. The only outbound request it makes on its own is the daily release check, which can be disabled with `UPDATE_CHECK=false`.

## Screenshots

<p align="center">
  <img src=".github/screenshots/01-board.png" alt="Kanban board grouped by status" width="49%" />
  <img src=".github/screenshots/08-board-dark.png" alt="The same board in the dark theme" width="49%" />
</p>
<p align="center">
  <img src=".github/screenshots/03-backlog.png" alt="Scrum backlog with the active sprint" width="49%" />
  <img src=".github/screenshots/02-table.png" alt="Table view with bulk editing" width="49%" />
</p>
<p align="center">
  <img src=".github/screenshots/04-issue.png" alt="Issue with rich-text description, subtasks and comments" width="49%" />
  <img src=".github/screenshots/06-wiki.png" alt="Project wiki pages" width="49%" />
</p>
<p align="center">
  <img src=".github/screenshots/05-reports.png" alt="Velocity and cumulative flow reports" width="49%" />
  <img src=".github/screenshots/07-burndown.png" alt="Sprint burndown chart" width="49%" />
</p>

## Features

- **Issues as documents.** Every issue has typed properties (status, assignee, priority, estimate,
  sprint, labels, due date, custom fields) and a full block editor body with checklists, tables,
  code and attachments. Hierarchy: epics → tasks/stories/bugs → subtasks, plus issue links.
- **One data model, many views.** List, board, table, calendar and timeline over the same
  filter/group/sort query; personal and shared saved views, drag and drop, bulk edits, CSV export.
- **Progressive complexity.** Start with a simple Kanban board; switch on sprints, story points and
  epics per project. Scrum projects get a backlog, sprint start/complete, burndown, velocity and
  cumulative flow reports.
- **Wiki pages.** Nested pages per project with real-time collaborative editing, page links, embedded
  issue lists and backlinks between pages and issues.
- **Collaboration.** Realtime updates, comments (including internal comments hidden from guests),
  mentions, watchers, in-app and email notifications.
- **Automation and integrations.** "When X → do Y" rules, outgoing webhooks, personal API tokens,
  OpenAPI docs, CSV import from Jira and JSON import from Trello.
- **Teams and access.** Admin/member/guest workspace roles, private projects, project roles, invitations,
  OIDC single sign-on and LDAP/Active Directory login.
- **Easy to operate.** One Docker image plus PostgreSQL, automatic migrations, backup/restore CLI and
  scheduled backups, local disk or S3-compatible storage, Prometheus metrics, Helm chart.
- **Languages.** English and Russian interface; dark and light themes; keyboard shortcuts and a command
  palette (`Ctrl/Cmd+K`).

## Installation (Docker)

Requirements: Docker with the Compose plugin. Every release publishes a prebuilt multi-arch
image (`linux/amd64` and `linux/arm64` — including Apple Silicon and ARM servers) to
`ghcr.io/fojia/spolix`, so installation needs no build tools: only `compose.yaml` and
`.env.example` from this repository.

### Quickstart

The simplest deployment uses the PostgreSQL service bundled in `compose.yaml`. Download the two
files into an empty directory (or clone the repository):

```sh
mkdir spolix && cd spolix
curl -fsSLO https://raw.githubusercontent.com/fojia/spolix/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/fojia/spolix/main/.env.example
```

Edit `.env`: set a strong `POSTGRES_PASSWORD` (for example the output of `openssl rand -hex 24`)
and `APP_URL` (the address users will open). Then start it:

```sh
docker compose pull
docker compose --profile bundled-db up -d
```

The optional Caddy profile and the nginx example also need the files under `deploy/`; clone the
repository when you use them.

To use an external PostgreSQL (>= 15) instead, set `DATABASE_URL` in `.env` and start without the profile:

```sh
# .env: DATABASE_URL=postgres://user:password@postgres.example.com:5432/app
docker compose pull
docker compose up -d
```

`DATABASE_URL` always wins when set. Otherwise the app uses the bundled database URL
`postgres://app:$POSTGRES_PASSWORD@postgres:5432/app`, which is only reachable with `--profile bundled-db`.

Open `APP_URL` (default `http://localhost:8080`). The first visit starts the setup wizard,
which creates the workspace and the administrator account. Database migrations run
automatically on every start.

Health check: `GET /api/v1/health` (reports the running version). API docs (OpenAPI): `/api/docs`.

### Custom domain (HTTPS)

The app serves the web UI, API and both WebSocket endpoints on one port, so any
TLS-terminating reverse proxy works. Two ready-made options:

**Caddy (automatic certificates).** `compose.yaml` includes an optional Caddy service:

```sh
# .env
DOMAIN=spolix.example.com
APP_URL=https://spolix.example.com
TRUST_PROXY=true
```

```sh
docker compose --profile bundled-db --profile caddy up -d
```

Point the domain's DNS A/AAAA record at the host and keep ports 80+443 reachable —
Caddy obtains and renews the certificate automatically (config: `deploy/caddy/Caddyfile`).

**nginx or another proxy.** Use `deploy/nginx/spolix.conf` as a starting point.
Whichever proxy you use, it must pass WebSocket upgrades — collaborative editing and
realtime events break otherwise — and `TRUST_PROXY=true` must be set so the app sees
the real client IP and the correct external scheme.

Always set `APP_URL` to the public `https://` URL: invitation links, secure cookies and
the OIDC callback derive from it, and it is also used to validate the browser Origin
of API requests and websockets. When OIDC is enabled, re-register
`https://<domain>/api/v1/auth/oidc/callback` at the identity provider after switching domains.

### Upgrading

```sh
docker compose pull
docker compose up -d
```

By default the deployment tracks the `latest` tag; pin `SPOLIX_VERSION` in `.env` to upgrade
deliberately. Migrations run automatically at startup. See [UPGRADING.md](UPGRADING.md) for
backups before upgrading, Helm upgrades and per-version breaking changes.

### Building from source

To run your own build instead of the prebuilt image (e.g. after editing the source), rebuild
and recreate — plain `up` keeps using the already-present image, so `--build` is required:

```sh
docker compose up -d --build   # add --profile bundled-db / --profile s3 as needed
```

The rebuild retags the same image name (`${SPOLIX_IMAGE:-ghcr.io/fojia/spolix}`), replacing
the prebuilt one locally; `docker compose pull` fetches the published image again. Source
builds report version `dev` on the health endpoint and the admin page.

### Configuration

| Variable                          | Default                 | Description                                                                             |
| --------------------------------- | ----------------------- | --------------------------------------------------------------------------------------- |
| `SPOLIX_IMAGE`                    | `ghcr.io/fojia/spolix`  | Image to deploy                                                                         |
| `SPOLIX_VERSION`                  | `latest`                | Image tag to deploy; pin a release (e.g. `0.1.0`) to upgrade deliberately               |
| `POSTGRES_PASSWORD`               | — (bundled mode)        | Password for the bundled PostgreSQL                                                     |
| `DATABASE_URL`                    | bundled PostgreSQL URL  | External PostgreSQL URL; unset when using `--profile bundled-db`                        |
| `APP_URL`                         | `http://localhost:8080` | Public URL; invitation links, default OIDC callback. `https://` secures cookies         |
| `APP_PORT`                        | `8080`                  | Port published on the host                                                              |
| `TRUST_PROXY`                     | `false`                 | Set `true` behind a reverse proxy                                                       |
| `LOG_LEVEL`                       | `info`                  | `fatal` … `trace`                                                                       |
| `STORAGE_DRIVER`                  | `local`                 | Attachment storage backend: `local` or `s3`                                             |
| `S3_BUCKET`                       | —                       | Bucket for attachments when `STORAGE_DRIVER=s3` (created automatically)                 |
| `S3_ENDPOINT`                     | empty (AWS S3)          | Endpoint for S3-compatible storage                                                      |
| `S3_REGION`                       | `us-east-1`             | S3 region/signing region                                                                |
| `ATTACHMENT_MAX_MB`               | `25`                    | Maximum attachment size                                                                 |
| `BACKUP_KEEP`                     | `7`                     | Daily backups kept by the opt-in `backup` compose service                               |
| `BACKUP_BEFORE_MIGRATION`         | `false`                 | Write a backup before applying migrations at startup                                    |
| `UPDATE_CHECK`                    | `true`                  | Ask GitHub once a day whether a newer release exists; shown to admins                   |
| `WEBHOOKS_ALLOW_PRIVATE_NETWORKS` | `false`                 | Allow webhook delivery to private/loopback addresses (SSRF protection is on by default) |
| `METRICS_TOKEN`                   | —                       | Enables `/metrics`; bearer token, minimum 16 characters                                 |
| `SMTP_HOST` … `SMTP_FROM`         | empty (email disabled)  | Outgoing email for invitations and notifications, see [Email](#email-smtp)              |

`docker compose down` preserves data volumes. Never use `docker compose down -v` unless you intend to
permanently destroy the database and all uploaded files.

### Email (SMTP)

Email is optional. Without it Spolix works fully: notifications stay in the app and the admin copies
invitation links by hand. To send invitation and notification emails, configure an SMTP server:

```sh
# .env
SMTP_HOST=smtp.example.com
SMTP_PORT=587          # 465 with SMTP_SECURE=true for implicit TLS
SMTP_SECURE=false      # false = STARTTLS on 587
SMTP_USER=spolix@example.com
SMTP_PASS=app-password
SMTP_FROM="Spolix <spolix@example.com>"
```

Emails are queued in PostgreSQL and retried with backoff when the SMTP server is unavailable. Users
receive them in their own interface language.

### OIDC single sign-on

Set `OIDC_ISSUER` and `OIDC_CLIENT_ID` together to enable SSO (Authorization Code flow with PKCE).
Register this redirect URI at the provider:

```text
<APP_URL>/api/v1/auth/oidc/callback
```

Set `OIDC_CLIENT_SECRET` when the provider issues one; public clients are supported through PKCE.
`OIDC_REDIRECT_URI` is only needed when the externally visible callback URL differs from the default
(for example because of reverse-proxy rewriting), and `OIDC_SCOPES` defaults to `openid profile email`.
In production the issuer and endpoints must use HTTPS.

SSO accounts are matched by lowercase email. The provider must send `email` and the spec-compliant
`email_verified: true` claim — a false, missing or malformed verification claim rejects the login.
When the verified email does not exist yet, Spolix automatically creates an active workspace **member**
with the workspace default locale. This is deliberate: the identity provider is the access boundary,
so use its application assignment/group rules to decide who may enter the workspace. Existing password
accounts with the same verified email are linked rather than duplicated; deactivated users cannot sign in.
OIDC-only accounts have no password and cannot use password login or password change unless a password is
later set administratively (`reset-password`).

### LDAP authentication

Set `LDAP_URL` and `LDAP_SEARCH_BASE` to enable password login against LDAP/Active Directory. Users may enter
either their directory uid or email address in the same login field. The default filter is
`(|(uid={{login}})(mail={{login}}))`; `{{login}}` is replaced by the RFC-4515-escaped input. For Active Directory use:

```sh
LDAP_SEARCH_FILTER='(sAMAccountName={{login}})'
LDAP_EMAIL_ATTRIBUTE=mail
```

`LDAP_BIND_DN` and `LDAP_BIND_PASSWORD` configure the service account used for the directory search; leave both empty
for anonymous search. `LDAP_EMAIL_ATTRIBUTE` must contain a valid email address, and `LDAP_NAME_ATTRIBUTE` supplies the
display name (default `cn`). `LDAP_TIMEOUT_MS` defaults to 5000.

Use `ldaps://` whenever possible, or `ldap://` with `LDAP_START_TLS=true`. Production requires one of the two.
`LDAP_TLS_REJECT_UNAUTHORIZED=false` is available only for controlled test/legacy deployments. When LDAP authentication
succeeds, Spolix links an existing active account with the same lowercase email or creates a workspace **member** with
the workspace default locale (the same just-in-time provisioning rule as OIDC). Deactivated users cannot sign in.

### Object storage

By default attachments are stored in the `uploads` Docker volume (`STORAGE_DRIVER=local`).
For object storage set `STORAGE_DRIVER=s3` and `S3_BUCKET`; the app creates the bucket at startup when
it does not exist. Static credentials are `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY`; leave them empty to use
the AWS SDK credential chain (for example instance/pod identity).

- **AWS S3:** leave `S3_ENDPOINT` empty and set `S3_REGION`.
- **Cloudflare R2, Garage, or another S3-compatible service:** set `S3_ENDPOINT` and credentials.
  `S3_FORCE_PATH_STYLE` defaults to `true` when an endpoint is set; override it only if your service requires
  virtual-hosted-style requests.
- **Bundled SeaweedFS:** enable the optional `s3` profile and use the internal endpoint:

```sh
# .env
STORAGE_DRIVER=s3
S3_ENDPOINT=http://seaweedfs:8333
S3_BUCKET=spolix-attachments
S3_ACCESS_KEY_ID=choose-a-long-random-access-key
S3_SECRET_ACCESS_KEY=choose-a-long-random-secret
```

```sh
docker compose --profile bundled-db --profile s3 up -d   # or only --profile s3 with external DATABASE_URL
```

To move existing attachments between backends, configure both `UPLOAD_DIR`/the local volume and the S3 settings,
then run `storage-migrate` against an empty target bucket/directory:

```sh
docker compose --profile s3 run --rm app \
  node /app/dist/cli.js storage-migrate --from local --to s3
```

Omit `--profile s3` when the target is external S3 rather than the bundled SeaweedFS service.
Use `--from s3 --to local` for the reverse direction. The command copies every object, verifies that source and
target counts match, prints a summary and does not delete the source. Switch `STORAGE_DRIVER` in `.env` and recreate
the app only after the migration succeeds; remove the old source manually when you no longer need it.

### Monitoring

Set `METRICS_TOKEN` (at least 16 characters) to expose a Prometheus endpoint at the server root `/metrics`.
It is not part of `/api/v1` and is absent when the variable is unset. Scrape it with bearer authorization:

```yaml
scrape_configs:
  - job_name: spolix
    static_configs:
      - targets: ['spolix.example.com:8080']
    authorization:
      type: Bearer
      credentials: '<same-token-as-METRICS_TOKEN>'
```

The endpoint exports Node.js process defaults plus `spolix_app_info`, HTTP request counters/durations labelled by
route template, PostgreSQL pool state, and open realtime/collaboration websocket connections.

### Backup, restore and operations

A backup is a directory of `db/*.jsonl` (one file per table, dumped in a single repeatable-read
transaction so all tables come from one consistent snapshot), the uploaded objects under `uploads/`
and a `manifest.json`. Backup and restore are storage-aware: objects are written to `uploads/` in the
backup regardless of the configured backend, and restore uploads them into the backend configured at
restore time.

**Manual backup and restore:**

```sh
docker compose exec app node /app/dist/cli.js backup --out /backups/manual-$(date +%F)
docker compose exec app node /app/dist/cli.js restore --from /backups/2026-01-01 --yes
docker compose exec app node /app/dist/cli.js reset-password --email admin@example.com  # new password once
```

Restore is destructive: it truncates all tables and requires a database superuser
(`session_replication_role`). Stop the app or accept downtime while restoring.

**Scheduled backups** are an opt-in compose service that backs up daily into the `backups` volume
(`/backups/<timestamp>`) and prunes all but the newest `BACKUP_KEEP` (default 7) directories:

```sh
docker compose --profile bundled-db --profile backup up -d
```

The first backup runs immediately when the service starts, then every 24 hours. To store backups on a
host path instead of a named volume, override the volume in a `compose.override.yaml`:

```yaml
volumes:
  backups:
    driver: local
    driver_opts:
      type: none
      o: bind
      device: /srv/spolix/backups
```

Whatever destination you use, copy the backups off the host regularly — the volume only protects
against application-level accidents, not disk or host loss.

**Pre-migration backup:** when `BACKUP_BEFORE_MIGRATION=true`, the app writes a backup to
`BACKUP_DIR/pre-migration-<timestamp>` before applying schema migrations at startup (keeping the
newest 5). In compose `BACKUP_DIR` defaults to `/backups`, so these land next to the scheduled ones.
This is a safety net for failed upgrades — it is **complementary to, not a replacement for**,
scheduled backups: it only runs when migrations are pending and only covers the moments you upgrade.

**Test your restore.** A backup you have never restored is a hope, not a backup. Occasionally copy a
backup directory to a scratch machine or database, run `restore` against it and verify that the data
comes back — the command is the same as above, only `DATABASE_URL` points at the scratch database.

In development the same commands run via `pnpm --filter @app/server cli <command>`.

Attachment objects that are no longer referenced and are older than 24 hours can be removed with
`docker compose exec app node /app/dist/cli.js storage-gc` (dry run; add `--yes` to delete).

## Kubernetes (Helm)

A Helm chart for Kubernetes lives in `deploy/helm/spolix` (the image defaults to the
published `ghcr.io/fojia/spolix`):

```sh
helm install app ./deploy/helm/spolix \
  --set database.existingSecret=my-db-secret \
  --set image.tag=0.1.0
```

See `deploy/helm/spolix/values.yaml` for all options (ingress, OIDC, LDAP, SMTP, storage, PVC, metrics). When using ingress-nginx, set `nginx.ingress.kubernetes.io/proxy-body-size` (for example `128m`) because its default 1m body limit can reject attachment and import uploads.
`backup.enabled=true` installs a scheduled backup CronJob and backup PVC; set `backup.schedule`, `backup.timeZone`,
and `backup.keep` as needed. With local attachment storage the job mounts the uploads PVC read-only and is constrained
to the app node for ReadWriteOnce volumes; use S3 or an RWX volume for multi-node deployments. `metrics.enabled=true`
configures the metrics secret, and `metrics.serviceMonitor.enabled=true` can render a Prometheus Operator
ServiceMonitor. LDAP is configured through the `ldap.*` values, with the bind password in a generated or existing
secret.

## Security

Please report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

## Trademarks

Jira and Trello are trademarks of Atlassian. Spolix is an independent project and is not affiliated with, endorsed by, or sponsored by Atlassian; the names are used only to identify the import formats Spolix supports.

## Development

Requirements: Node.js 22+, pnpm 10 (`corepack enable`), Docker.

```sh
pnpm install
pnpm db:up          # PostgreSQL and SeaweedFS for development and tests (compose.dev.yaml)
pnpm dev            # server on :8080, web on http://localhost:5173
```

| Command                           | What it does                                                          |
| --------------------------------- | --------------------------------------------------------------------- |
| `pnpm lint` / `pnpm format:check` | ESLint / Prettier                                                     |
| `pnpm typecheck`                  | TypeScript in all packages                                            |
| `pnpm test`                       | Unit and integration tests (server tests use the `app_test` database) |
| `pnpm e2e`                        | Builds the app and runs Playwright against the production build       |
| `pnpm db:generate`                | Generates a migration after changing `apps/server/src/db/schema.ts`   |

Repository layout: `apps/server` (Fastify API), `apps/web` (React SPA), `packages/shared`
(zod schemas, permissions, error codes), `packages/i18n` (en/ru translations), `e2e` (Playwright).

## Contributing

Bug reports and pull requests are welcome. Before opening a pull request run
`pnpm lint && pnpm format:check && pnpm typecheck && pnpm test` (see Development above) and add tests
for the behavior you change. All user-facing strings go through i18n (English and Russian).

## License

Spolix is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified
version for others over a network, the AGPL requires you to offer them its source code. Licenses of
bundled third-party components ship with the web build (`third-party-licenses.md`) and with each
server dependency in the Docker image.
