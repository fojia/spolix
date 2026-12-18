# Spolix

[![CI](https://github.com/fojia/spolix/actions/workflows/ci.yml/badge.svg)](https://github.com/fojia/spolix/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/fojia/spolix)](https://github.com/fojia/spolix/releases)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

**Issues, boards, sprints and a wiki in one self-hosted app for small teams.**

Plan work on a Kanban board or in Scrum sprints, write issues like documents and keep the team's
knowledge in a wiki next to the tasks — on your own server. No SaaS, no telemetry, no per-seat pricing.
And with a built-in MCP server, your AI agents work in the tracker right next to the team.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/board-dark.png" />
  <img src=".github/screenshots/board-light.png" alt="Spolix board with issues grouped by status" />
</picture>

## See it in action

A quick tour of the board, sprints and reports, and the wiki with live co-editing.

https://github.com/user-attachments/assets/cfa77d74-38c9-4bc5-b77d-595076a6ebaa

## Why Spolix

- **Everything in one place.** Tasks, sprint planning and documentation live together and link to
  each other, instead of being spread over a tracker, a board tool and a wiki.
- **Starts simple, grows with you.** A new project is a plain Kanban board. Turn on sprints, story
  points and epics only when the team needs them.
- **Yours to run.** One Docker image plus PostgreSQL, installed in a few minutes. Your data never
  leaves your server; the only outbound request is an optional daily update check.
- **Friendly to AI agents.** Claude Code, Cursor, Devin and other agents read and update issues and
  the wiki over MCP — each under its own revocable token, with the same permissions as a user.
- **Free and open source** under the AGPL-3.0 license.

## Features

- **Issues as documents** — status, assignee, priority, estimate, due date, labels and custom fields,
  plus a rich editor with checklists, tables, code and attachments. Epics → tasks → subtasks and links
  between issues.
- **Many views of the same work** — board, list, table, calendar and timeline with filters, grouping,
  saved views, drag and drop, bulk editing and CSV export.
- **Scrum when you want it** — backlog, sprints, burndown, velocity and cumulative flow reports.
- **Wiki** — nested pages with real-time co-editing, links to issues and embedded issue lists.
- **Teamwork** — comments with mentions, internal comments hidden from guests, watchers, in-app and
  email notifications, live updates.
- **Automation and integrations** — "when X, do Y" rules, webhooks, API tokens with OpenAPI docs,
  import from Jira (CSV) and Trello (JSON).
- **Built for AI agents** — an [MCP server](MCP.md) lets Claude Code, Cursor, Devin and other
  agents search and triage issues, manage sprints and update the wiki with a user's API token;
  Markdown import/export on every document, a "Copy for AI" button on issues, and activity
  history that shows which changes came from an agent or MCP client.
- **Access control** — admin, member and guest roles, private projects, invitations, single sign-on
  (OIDC) and LDAP / Active Directory.
- **Comfortable to use** — English and Russian interface, light and dark themes, keyboard shortcuts
  and a command palette (`Ctrl/Cmd+K`).

## Screenshots

**An issue is a document** — properties at the top, a rich description, subtasks, links and the discussion below.

<img src=".github/screenshots/issue.png" alt="Issue page with description, subtasks, links, attachments and comments" />

**The wiki lives next to the work** — nested pages, real-time co-editing and links to issues.

<img src=".github/screenshots/wiki.png" alt="Project wiki with a page tree and a handbook page" />

## Quick start

You need [Docker](https://docs.docker.com/get-docker/) with the Compose plugin. The prebuilt image runs
on `amd64` and `arm64` (including Apple Silicon).

**1. Download two files**

```sh
mkdir spolix && cd spolix
curl -fsSLO https://raw.githubusercontent.com/fojia/spolix/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/fojia/spolix/main/.env.example
```

**2. Set a database password**

Open `.env` and replace `POSTGRES_PASSWORD=change-me` with a long random value — for example the output
of `openssl rand -hex 24`.

**3. Start Spolix**

```sh
docker compose --profile bundled-db up -d
```

Open [http://localhost:8080](http://localhost:8080). The setup wizard creates your workspace and the
administrator account — then invite your team from the admin page. If people will open Spolix from other
machines, set `APP_URL` in `.env` to the address they use (it is used in invitation links) and run the
command above again.

To update later: `docker compose --profile bundled-db pull && docker compose --profile bundled-db up -d`.

## Next steps

Using Claude Code, Cursor, Devin or another agent with Spolix? The [MCP guide](MCP.md) covers setup,
recommended bot users and a first agent workflow.

The [administration guide](ADMIN.md) covers everything beyond the first start:

- [Your own domain with HTTPS](ADMIN.md#custom-domain-and-https) (Caddy with automatic certificates, or nginx)
- [Email notifications](ADMIN.md#email-smtp), [single sign-on](ADMIN.md#single-sign-on-oidc) and
  [LDAP / Active Directory](ADMIN.md#ldap--active-directory)
- [Backups and restore](ADMIN.md#backups-and-restore) — please set these up before you rely on Spolix
- [External PostgreSQL](ADMIN.md#external-postgresql), [S3 storage](ADMIN.md#attachment-storage),
  [monitoring](ADMIN.md#monitoring) and [Kubernetes (Helm)](ADMIN.md#kubernetes-helm)
- [All configuration options](ADMIN.md#configuration-reference) and [upgrade notes](UPGRADING.md)

Moving from Jira or Trello? Import your issues in **Project settings → Import**.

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
`pnpm lint && pnpm format:check && pnpm typecheck && pnpm test` and add tests for the behavior you
change. All user-facing strings go through i18n (English and Russian). Changes that would break existing
installations or integrations need to be discussed in an issue first — see
[breaking changes](RELEASING.md#breaking-changes).

## Security

Please report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

## License

Spolix is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified
version for others over a network, the AGPL requires you to offer them its source code. Licenses of
bundled third-party components ship with the web build (`third-party-licenses.md`) and with each
server dependency in the Docker image.

Jira and Trello are trademarks of Atlassian. Spolix is an independent project and is not affiliated with,
endorsed by, or sponsored by Atlassian; the names are used only to identify the import formats Spolix supports.
