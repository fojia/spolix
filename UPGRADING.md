# Upgrading

How administrators upgrade an existing installation. Database migrations run automatically
at startup — upgrading is replacing the image and restarting. Breaking changes and any
required manual steps are listed per version at the bottom of this file; read them before
upgrading, especially when skipping versions.

Before every upgrade, make sure you have a backup you could restore
([administration guide](ADMIN.md#backups-and-restore)). Set `BACKUP_BEFORE_MIGRATION=true`
in `.env` so the app writes a backup automatically before applying pending migrations.

## Compatibility promise

After 0.3.0 we aim to ship releases without breaking changes. Patch releases (`x.y.Z`)
never contain them. When a breaking change cannot be avoided in a minor release, it is
announced in advance where possible (deprecated first, removed in a later release), listed
under **Breaking changes by version** below with the manual steps it needs, and marked in the
changelog. A change counts as breaking if an existing installation or integration needs any
action after upgrading — see the definition in [RELEASING.md](RELEASING.md#breaking-changes).

## Docker compose

```sh
docker compose pull
docker compose up -d
```

`docker compose pull` fetches the newest image for the tag in use — `latest` by default.
To run a fixed version instead of tracking latest, pin it in `.env`:

```
SPOLIX_VERSION=0.1.0
```

and change it deliberately when you upgrade. Verify the running version afterwards on the
admin page (About) or via `curl .../api/v1/health`.

If you built from source instead of using the prebuilt image, pull the new source
(`git pull`) and rebuild with `docker compose up -d --build`.

## Helm

Bump the image tag (or use the chart matching the release) and upgrade:

```sh
helm upgrade app ./deploy/helm/spolix \
  --set database.existingSecret=my-db-secret \
  --set image.tag=0.1.0
```

Migrations run automatically when the new pod starts. The chart stops the old pod first (`Recreate`
strategy), so there is a short downtime while the pod restarts.

## Breaking changes by version

### 0.6.0

Write endpoints `PATCH /users/:id` and `DELETE /projects/:key` now reject API tokens with
`403 SESSION_REQUIRED`: integrations performing these operations must use a signed-in session
instead of a token.

Resetting a password (through a reset link or `cli reset-password`) now revokes all of the user's
API tokens in addition to signing out their sessions. Affected users must create new API tokens;
existing tokens return `401`. Changing the password on the profile page keeps API tokens working.

HSTS is now served by the application itself whenever `APP_URL` is an https URL (default
max-age one year). If your reverse proxy already adds a `strict-transport-security` header,
drop one of the two to avoid duplicates — the sample Caddyfile no longer adds its own. To
disable HSTS (or make browsers forget a previously sent policy), set `HSTS_MAX_AGE=0`, which
sends `max-age=0`.

### 0.3.0

Integrations that create API tokens or invite users with an API token must now use a signed-in session for those operations.

Email notifications for general issue updates are now off by default for every user. Mentions, comments and
assignments are still emailed. Users can re-enable general issue-update emails or turn off the other types
on their profile page.

Deleting an issue or wiki page now moves it to the project trash (restorable for `TRASH_RETENTION_DAYS`, default
30). Attachment files are deleted only when the trash item is purged, so storage is freed later than before.

The Helm chart refuses `replicaCount` greater than 1 — set it to 1 (or 0 to stop the app) before upgrading. The
deployment now uses the `Recreate` strategy, so expect a short downtime during upgrades.

Webhook receivers get at most one `issue.updated` per issue per minute for description edits made in the editor;
field changes are still delivered individually. Payloads keep all previous fields and add full issue/comment data.

### 0.2.0

After upgrading, run `storage-gc` once (`docker compose exec app node /app/dist/cli.js storage-gc`,
then repeat with `--yes`) to remove orphaned attachment files left by earlier versions. The
`integer_estimates` migration rounds fractional story-point estimates up to whole numbers. API
clients that check the response to an oversized attachment upload should expect
`413 PAYLOAD_TOO_LARGE` instead of `400 VALIDATION_ERROR`.

### 0.1.0

First release — nothing to migrate. Breaking changes and required manual steps of later
versions will be listed here.
