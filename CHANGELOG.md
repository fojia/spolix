# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Version numbering starts at the first tagged release, `0.1.0`. While the project is
pre-1.0, minor versions may include breaking changes; they are documented per version
in [UPGRADING.md](UPGRADING.md).

## [Unreleased]

## [0.6.0] - 2026-12-22

### Security

- **Breaking:** write endpoints `PATCH /users/:id` and `DELETE /projects/:key` now require a session; API tokens (of any scope) receive `403 SESSION_REQUIRED`.
- **Breaking:** resetting a password (through a reset link or `cli reset-password`) now revokes all of the user's API tokens along with their sessions; tokens must be reissued afterwards. Changing the password on the profile page keeps them.
- Webhook delivery DNS resolution and connection are now pinned together: the socket connects only to addresses validated as public in the connection's own lookup, closing the DNS-rebinding residual risk.
- Request JSON nested deeper than 256 levels is rejected with a validation error instead of overflowing recursive validators.
- `strict-transport-security` is now sent by the app when `APP_URL` is https (configurable via `HSTS_MAX_AGE`); the sample Caddyfile no longer adds its own header.
- Backlinks on issues and wiki pages no longer reveal keys and titles of issues or pages from private projects the reader cannot access.
- Notifications mentioning an issue are hidden from the list and unread counters once the recipient loses access to the issue's project.
- Collaborative editing now strips `javascript:`/`data:` link URLs from the stored document mirror, like the REST write path already did.
- Webhook URLs are validated for scheme and embedded credentials even when `WEBHOOKS_ALLOW_PRIVATE_NETWORKS=true`; only the private-address check is skipped now.
- A failing webhook delivery attempt no longer crashes the server process, and stray unhandled promise rejections are logged instead of terminating the process.
- Expired sessions and stale password-reset rows are now purged hourly.

### Fixed

- Removing an issue link now records a `link.removed` activity entry and notifies both sides of the link; duplicate link creation is silent instead of recording phantom activity.
- Automation rules that fail at runtime now record the failure (`lastError`, visible in project settings) instead of vanishing silently; editing the rule or a later successful run clears it.
- Password-reset requests now respond immediately instead of waiting for the email send, removing the account-dependent timing signal.
- Read-only API tokens can now use `POST /api/v1/projects/:key/views/run` and the MCP `list_issues` tool; both are pure queries but were rejected by the write-method blanket rule.
- Empty PATCH bodies on statuses, issue types, labels, automation rules, sprints and webhooks return the unchanged resource instead of a 500; renaming a label to an existing name is a validation error instead of a 500.
- Changing a status's category now fixes `completedAt` on its issues: set when the status becomes a done category, cleared when it leaves it — issues no longer vanish from or stick to the default board filters.
- Date filters in views (`due before today`, relative `±Nd`, custom date fields) resolve calendar days in the workspace time zone instead of UTC, and invalid date values are a 400 instead of a database error.
- A broken automation rule (deleted label or status, unassignable user, disabled feature) no longer fails the issue create/update that triggered it; the rule is skipped and other rules still apply.
- Several automation rules firing on the same change no longer overwrite each other's results.
- Activity provenance (`via`) is now recorded for issue moves, bulk updates and the issue updates caused by sprint completion — agent/MCP actions are visible in history there too.
- Notification email links are well-formed when `APP_URL` ends with a trailing slash.
- Restoring an open issue from the trash no longer re-assigns it to a user deleted in the meantime.
- Concurrent admin demotions/deletions are serialized so the workspace cannot end up without an active admin.

### Changed

- `HSTS_MAX_AGE` (default 31536000) controls the HSTS max-age; `0` sends `max-age=0` which makes browsers forget the policy.
- `COOKIE_SECURE` and `AUTH_RATE_LIMIT` are now passed through by `compose.yaml` and documented; an empty `COOKIE_SECURE` derives the flag from the `APP_URL` scheme as before.

## [0.5.0] - 2026-12-18

### Added

- MCP tools for planning and project context: `list_issues` with filters (status, type, assignee, sprint, label, text) running on the view engine, `list_pages`, `get_project`, and sprint management (`create_sprint`, `start_sprint`, `complete_sprint`).
- MCP ergonomics: labels and sprints can be given by name, `assignee: null` unassigns an issue, unknown tool arguments are rejected instead of silently dropped, and a repeated leading page-title heading is stripped when writing wiki Markdown.
- Operation provenance: API tokens can be flagged as automation credentials, and activity entries record whether a change came from a human session, MCP (including the MCP client name when reported) or an automation token. Issue history and wiki page version history show this in the UI.
- Inline images in Markdown round-trips: attachment image URLs parse back into image nodes instead of degrading to plain links.

### Fixed

- Links and mentions in the initial issue description now create document references and backlinks immediately, like links added by later edits or comments; mentioned users receive the usual mention notification.
- Bulk imports store the same initial-description references without sending mention notifications.
- Editor normalization that only adds or removes trailing empty paragraphs is no longer treated as a document change: it does not create wiki page versions, bump document versions or emit change events

## [0.4.0] - 2026-12-17

### Added

- MCP server at `POST /api/v1/mcp`: AI agents (Claude Code, Cursor, Devin and other MCP clients) can search, read, create and update issues and wiki pages with a user's API token. Tool list follows the token scope — read-only tokens get read tools only.
- Markdown API: `GET /api/v1/issues/:key/markdown` (full AI-friendly snapshot with properties, links, subtasks, attachments and comments), `GET /api/v1/pages/:id/markdown`, and both document endpoints now accept `markdown` instead of ProseMirror JSON.
- “Copy for AI” button on issues copies the same Markdown snapshot to the clipboard.
- Issue description templates (bug report, feature) in the create-issue dialog.

### Security

- Stored-XSS hardening: link URLs in documents are limited to `http`, `https` and `mailto` (plus relative and anchor links); anything else is stripped server-side on write. Crafted ProseMirror JSON or Markdown could previously store clickable `javascript:` links.
- Markdown input is depth-checked before parsing: a few kilobytes of pathologically nested lists or blockquotes could otherwise crash the server process.
- Document JSON writes are depth-limited for the same reason.
- Markdown exports flatten and escape titles, user names and filenames interpolated into the scaffold — embedded newlines or brackets could otherwise forge structural sections (fake comments or headings) for the AI agents reading them.
- Wiki page titles in Markdown exports resolve only pages the reader can access; a title from an inaccessible private project no longer appears.

## [0.3.0] - 2026-12-15

### Added

- Import wiki pages from Markdown files and export pages as Markdown.

- Due date reminders (in-app and email) the day before and once when overdue.

- Images in issue descriptions, comments and wiki pages (paste, drag and drop or toolbar button).
- Password reset: “Forgot password?” by email when SMTP is configured, and one-time reset links for admins.
- Email notification preferences on the profile page.
- Webhook retries with backoff, delivery log with redelivery and test events, `issue.created` event and full issue/comment data in payloads.
- API tokens can be read-only and can expire.
- `OIDC_ALLOWED_DOMAINS` and `OIDC_AUTO_PROVISION` to control which single sign-on users get an account.
- Mobile-friendly layout for phones and small tablets.
- Permanently delete archived projects (workspace admins).
- Delete users: personal data is erased and their content is attributed to “Deleted user”.
- Project trash: deleted issues and pages can be restored for 30 days (`TRASH_RETENTION_DAYS`).
- Version history for wiki pages with restore.
- Workspace time zone (admin settings) used for report day boundaries.
- Active sessions on the profile page with sign-out per device and everywhere else.

### Security

- **Breaking:** API tokens can no longer create or revoke tokens, change the password, create password reset links or invite users; these require a signed-in session.

### Changed

- **Breaking:** Deleting an issue or page moves it to the trash; attachment files are removed when the trash item is purged.
- Search matches word prefixes in issue descriptions.

- **Breaking:** Helm chart refuses `replicaCount` greater than 1: Spolix supports a single replica (realtime updates and collaborative editing run in process).
- Helm deployment uses the `Recreate` strategy, so upgrades no longer briefly run two pods or hang on a ReadWriteOnce uploads volume.
- **Breaking:** Emails for general issue updates are off by default; mentions, comments and assignments are still emailed.
- **Breaking:** Document autosaves trigger at most one `issue.updated` webhook per issue per minute.

## [0.2.0] - 2026-12-08

### Security

- State-changing API requests from a foreign Origin are rejected.

### Changed

- Archived projects are read-only and excluded from search.
- Estimates are whole story points; existing fractional values are rounded up during migration.
- Oversized attachment uploads are rejected with `413 PAYLOAD_TOO_LARGE` instead of `400 VALIDATION_ERROR`.

### Added

- `storage-gc` CLI command for removing orphaned attachment files.

### Fixed

- REST document saves no longer get reverted by the collaborative editor.
- Open realtime/collaboration connections lose access immediately on logout, deactivation and permission changes.
- Document and comment content is validated against the editor schema on every write.
- Concurrent wiki page moves no longer fail with 500 or create cycles.
- Imports larger than 1 MB no longer fail; oversized requests report a clear "too large" error.
- Deleting an issue now removes its attachment files; backups include only referenced files.

## [0.1.0] - 2026-12-01

First public release.

### Added

- Projects from Kanban/Scrum templates: issues with typed properties and custom fields,
  hierarchy (epic/standard/subtask), labels, sprints with burndown/velocity reports.
- Views engine: list/board/table/calendar/timeline over one filter/group/sort query model; system backlog
  and board, personal and shared views, CSV export, bulk operations.
- Wiki pages: nested tree per project, collaborative block editor shared with issue
  descriptions, `[[` page references, explicit issue↔page links, backlinks.
- Collaboration: realtime updates, in-app and email notifications, watchers, mentions,
  comments, activity history.
- Workspace administration: invitations, admin/member/guest roles, OIDC single sign-on,
  personal API tokens, outgoing webhooks, automation rules, CSV import (Jira/Trello).
- Attachments on local disk or S3-compatible storage, with an opt-in bundled SeaweedFS
  service and a storage migration command.
- Operations: single Docker image, compose deployment with optional bundled PostgreSQL,
  Helm chart, transactional backup/restore CLI, opt-in scheduled and pre-migration backups.
- Release infrastructure: version reported by `/api/v1/health`, admin update check with
  an opt-out, multi-arch images published to ghcr.io for every GitHub Release.
- Internal comments visible only to workspace members.
- LDAP login with just-in-time user provisioning.
- Prometheus metrics endpoint and instrumentation.
- Helm scheduled backups and an optional Prometheus ServiceMonitor.
- Webhook events `comment.updated` and `comment.deleted`.
- Bundled third-party license file in the web build.

[Unreleased]: https://github.com/fojia/spolix/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/fojia/spolix/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/fojia/spolix/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/fojia/spolix/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/fojia/spolix/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/fojia/spolix/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/fojia/spolix/releases/tag/v0.1.0
