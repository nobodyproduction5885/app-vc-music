import test from 'node:test';
import assert from 'node:assert/strict';

import { createRepository } from '../src/domain/model.js';
import { validateRepository } from '../src/domain/repositoryIntegrity.js';
import { createCommit } from '../src/domain/versionControl.js';
import { createReleaseTag } from '../src/domain/versionOperations.js';

function repository() {
  const value = createRepository('Release validation');
  const initial = createCommit(value, 'Initial');
  return { value, initial };
}

test('repository, commit, and release timestamps must be parseable', () => {
  const { value, initial } = repository();
  value.createdAt = 'not-a-date';
  assert.throws(() => validateRepository(value), /repository.createdAt/);
  value.createdAt = new Date().toISOString();
  value.updatedAt = 'not-a-date';
  assert.throws(() => validateRepository(value), /repository.updatedAt/);
  value.updatedAt = new Date().toISOString();
  value.commits[initial.id].createdAt = 'not-a-date';
  assert.throws(() => validateRepository(value), /commit .*createdAt/);
  value.commits[initial.id].createdAt = new Date().toISOString();
  const release = createReleaseTag(value, { name: 'Timestamp', commitId: initial.id });
  value.releases[release.id].createdAt = 'not-a-date';
  assert.throws(() => validateRepository(value), /release .*createdAt/);
});

test('imported release names remain case-insensitively unique', () => {
  const { value, initial } = repository();
  const first = createReleaseTag(value, { name: 'Original Release', commitId: initial.id });
  value.releases.release_duplicate = {
    id: 'release_duplicate',
    name: '  original release  ',
    notes: '',
    commitId: initial.id,
    createdAt: new Date(Date.parse(first.createdAt) + 1).toISOString(),
  };
  assert.throws(() => validateRepository(value), /duplicated/);
});

test('distinct valid releases pass repository validation', () => {
  const { value, initial } = repository();
  createReleaseTag(value, { name: 'Original', commitId: initial.id });
  createReleaseTag(value, { name: 'Remaster', commitId: initial.id });
  assert.equal(validateRepository(value), value);
});
