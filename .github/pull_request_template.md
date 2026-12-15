## Summary

<!-- What does this change and why? -->

## Compatibility

- [ ] No breaking changes (existing installations and integrations need no action after upgrading)
- [ ] Contains a breaking change, approved in issue #___ — documented with a `**Breaking:**` entry in
      `CHANGELOG.md` and upgrade steps in `UPGRADING.md`

See [what counts as breaking](../RELEASING.md#breaking-changes).

## Checklist

- [ ] `pnpm lint && pnpm format:check && pnpm typecheck && pnpm test` pass
- [ ] Tests cover the changed behaviour
- [ ] New user-facing strings are translated (English and Russian)
