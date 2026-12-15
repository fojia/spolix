# Releasing

How maintainers cut a release. Versioning is semver, starting at `0.1.0`.

## Breaking changes

Releases should not contain breaking changes. A change is **breaking** when an existing
installation or integration needs any action after upgrading, including:

- **REST API / OpenAPI:** removing or renaming endpoints, fields or query parameters; changing a
  field's type or meaning; new required inputs; stricter validation of previously accepted input;
  different status or error codes for the same situation; permission changes that deny
  previously allowed calls (API tokens included).
- **Webhooks:** removed or renamed events, removed or changed payload fields, signature/header changes.
- **Configuration:** renamed or removed environment variables, Helm values or compose profiles;
  changed defaults that alter behaviour; new required settings.
- **Data:** migrations that delete or rewrite user data, need manual steps, can't run online on a
  large database, or make downgrading impossible without a restore.
- **Behaviour users rely on:** changed defaults (notifications, permissions, retention), removed
  features, changed CLI commands or flags, raised minimum versions (Node, PostgreSQL, Kubernetes).

Additive changes (new endpoints, optional fields, new events, new opt-in settings) are not breaking.

How to handle them:

1. **Discuss before implementing.** Any proposed breaking change is raised in an issue (or with the
   maintainer before work starts) together with a non-breaking alternative — additive field, opt-in
   setting, new endpoint/event next to the old one, or a deprecation period. Implementation starts
   only after the breaking variant is explicitly approved.
2. **Prefer deprecation.** Keep the old behaviour working for at least one minor release, mark it
   under `### Deprecated` in the changelog (and in the API docs / logs where possible), and remove
   it in a later release.
3. **Document what ships.** Every approved breaking change gets a changelog entry starting with
   `**Breaking:**` and a section with upgrade steps under the version in
   [UPGRADING.md](UPGRADING.md#breaking-changes-by-version). Patch releases never contain them.

## Release checklist

1. **Update [CHANGELOG.md](CHANGELOG.md).** Move everything under `Unreleased` into a new
   `## [x.y.z] - YYYY-MM-DD` section and leave `Unreleased` empty.
2. **Bump the Helm chart** in `deploy/helm/spolix/Chart.yaml`: `version` is the chart
   version, `appVersion` the app version being released — set both to `x.y.z` (no leading `v`).
   If the release changes values or templates, bump them according to the chart change instead.
3. **Commit** the changelog and chart bump (e.g. `release: v0.x.y`) and push `main`.
4. **Publish the GitHub Release** — this is what triggers the release workflow:
   - **Web UI:** _Releases → Draft a new release → Choose a tag_, type `v0.x.y` and pick
     _Create new tag on publish_, target `main`. Click _Generate release notes_, review them,
     tick _Set as a pre-release_ for `-rc`/`-beta` versions, then _Publish release_.
   - **CLI alternative:** `gh release create v0.x.y --target main --generate-notes`
     (add `--prerelease` for pre-releases).

   A plain `git push origin v0.x.y` does **not** start the workflow on its own; create the
   release for that tag afterwards (UI or `gh release create v0.x.y --verify-tag --generate-notes`).

5. **The release workflow takes over** (`.github/workflows/release.yml`): it builds the
   multi-arch image (linux/amd64 + linux/arm64) with `APP_VERSION=x.y.z` baked in and pushes
   `ghcr.io/<owner>/<repo>:x.y.z`, `:x.y` and — unless the release is a pre-release or the tag
   has a suffix such as `-rc.1` — `:latest`. The arm64 build runs under emulation, so expect it
   to take a while; the release page is already public during the build.
6. **First release only:** open the package page (_profile → Packages → spolix → Package
   settings_) and set the visibility to **Public** if it is private, so `docker pull` works
   without logging in. Check that the package is linked to the repository.
7. **Verify:**
   - `docker pull ghcr.io/<owner>/<repo>:x.y.z` works on both amd64 and arm64;
   - the image reports the new version: `curl .../api/v1/health` → `"version": "x.y.z"`;
   - the release notes render correctly; edit them if needed.

If the workflow fails, fix the cause on `main` and re-run it from the _Actions_ tab
(_Re-run all jobs_) when the fix does not need to be part of the tagged commit. Otherwise
delete the release and the tag (`gh release delete v0.x.y --cleanup-tag`) and publish again.

## Repository references

The canonical repository is `github.com/fojia/spolix`. GitHub Actions workflows use
`${{ github.repository }}` dynamically and work under any owner; the functional
references (compose image defaults, `UPDATE_CHECK_REPO`, README/ADMIN.md, helm values,
`APP_REPO_URL`) are already set to `fojia/spolix`.
