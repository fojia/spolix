# Upgrading

How administrators upgrade an existing installation. Database migrations run automatically
at startup — upgrading is replacing the image and restarting. Breaking changes and any
required manual steps are listed per version at the bottom of this file; read them before
upgrading, especially when skipping versions.

Before every upgrade, make sure you have a backup you could restore
([administration guide](ADMIN.md#backups-and-restore)). Set `BACKUP_BEFORE_MIGRATION=true`
in `.env` so the app writes a backup automatically before applying pending migrations.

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

### Unreleased

Integrations that create API tokens or invite users with an API token must now use a signed-in session for those operations.

Email notifications for general issue updates are now off by default for every user. Mentions, comments and
assignments are still emailed. Users can re-enable general issue-update emails or turn off the other types
on their profile page.

### 0.2.0

After upgrading, run `storage-gc` once (`docker compose exec app node /app/dist/cli.js storage-gc`,
then repeat with `--yes`) to remove orphaned attachment files left by earlier versions. The
`integer_estimates` migration rounds fractional story-point estimates up to whole numbers. API
clients that check the response to an oversized attachment upload should expect
`413 PAYLOAD_TOO_LARGE` instead of `400 VALIDATION_ERROR`.

### 0.1.0

First release — nothing to migrate. Breaking changes and required manual steps of later
versions will be listed here.
