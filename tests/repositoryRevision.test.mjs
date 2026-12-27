import test from 'node:test';
import assert from 'node:assert/strict';

import { createRepository } from '../src/domain/model.js';
import { migrateRepository, validateRepository } from '../src/domain/repositoryIntegrity.js';
import { createCommit } from '../src/domain/versionControl.js';

function repository() {
  const value = createRepository('Revision');
  createCommit(value, 'Initial');
  return value;
}

test('new repositories begin at revision zero', () => {
  const value = repository();
  assert.equal(value.revision, 0);
  validateRepository(value);
});

test('older repositories migrate a missing revision to zero', () => {
  const value = repository();
  value.schemaVersion = 2;
  delete value.revision;
  delete value.releases;
  const migrated = migrateRepository(value);
  assert.equal(migrated.schemaVersion, 3);
  assert.equal(migrated.revision, 0);
  validateRepository(migrated);
});

test('invalid imported revisions normalize to zero during migration', () => {
  for (const revision of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, 'invalid']) {
    const value = repository();
    value.revision = revision;
    const migrated = migrateRepository(value);
    assert.equal(migrated.revision, 0);
    validateRepository(migrated);
  }
});

test('validated schema-v3 repositories reject invalid revisions', () => {
  const value = repository();
  value.revision = -1;
  assert.throws(() => validateRepository(value), /revision/);
  value.revision = 1.25;
  assert.throws(() => validateRepository(value), /revision/);
});
