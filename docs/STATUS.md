# Music Version Lab · Current scope

Experiment with comparing, merging and restoring versions of musical arrangements.

The browser stores project state locally. Export a copy and verify it from a second browser origin before clearing storage.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../tests/actionCatalog.test.mjs). Compare the observed result with the expected behavior before relying on it.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Test references

- [`tests/actionCatalog.test.mjs`](../tests/actionCatalog.test.mjs)
- [`tests/audioEngine.test.mjs`](../tests/audioEngine.test.mjs)
- [`tests/browserAcceptanceCli.test.mjs`](../tests/browserAcceptanceCli.test.mjs)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.
