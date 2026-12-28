# Music Version Lab

**Fun project · Creative sandbox** · Source under review

Experiment with comparing, merging and restoring versions of musical arrangements.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`tests/actionCatalog.test.mjs`](tests/actionCatalog.test.mjs).

Use a short original arrangement. Save two versions, inspect the merge and restore the earlier copy in a separate origin. Confirm the assets are present before deleting browser data.

## Scope and data

The browser stores project state locally. Export a copy and verify it from a second browser origin before clearing storage.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a compatible later 24.x release and npm. See [package scripts](package.json) for the available checks. Start in a clean checkout at the repository root.

```sh
npm run verify
```

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[Source-available evaluation](LICENSE) applies to the original project material. Third-party components retain their own terms.
