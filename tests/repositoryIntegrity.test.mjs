import test from 'node:test';
import assert from 'node:assert/strict';

import { createCommit } from '../src/domain/versionControl.js';
import { createRepository } from '../src/domain/model.js';
import { migrateRepository, referencedAssetHashes, validateRepository } from '../src/domain/repositoryIntegrity.js';

const HASH = 'b'.repeat(64);

function repositoryWithAsset() {
  const repository = createRepository('Integrity');
  repository.working.assets[HASH] = { hash: HASH, name: 'source.wav', duration: 2, size: 2, type: 'audio/wav', peaks: [] };
  repository.working.tracks[0].clips.push({
    id: 'clip_source', assetHash: HASH, name: 'Source', start: 0, offset: 0, duration: 2, gain: 1, fadeIn: 0, fadeOut: 0,
  });
  createCommit(repository, 'With source');
  return repository;
}

test('valid repository graph passes validation', () => {
  const repository = repositoryWithAsset();
  assert.equal(validateRepository(repository), repository);
});

test('schema v1 migrates explicitly to v3 with fade and release defaults', () => {
  const repository = repositoryWithAsset();
  repository.schemaVersion = 1;
  repository.working.schemaVersion = 1;
  delete repository.releases;
  delete repository.working.tracks[0].clips[0].fadeIn;
  delete repository.working.tracks[0].clips[0].fadeOut;
  for (const commit of Object.values(repository.commits)) {
    commit.snapshot.schemaVersion = 1;
    delete commit.snapshot.tracks[0].clips[0].fadeIn;
    delete commit.snapshot.tracks[0].clips[0].fadeOut;
  }
  const migrated = migrateRepository(repository);
  assert.equal(migrated.schemaVersion, 3);
  assert.deepEqual(migrated.releases, {});
  assert.equal(migrated.working.tracks[0].clips[0].fadeIn, 0);
  assert.equal(migrated.working.tracks[0].clips[0].fadeOut, 0);
  validateRepository(migrated);
});

test('schema v2 migrates release storage without changing history', () => {
  const repository = repositoryWithAsset();
  repository.schemaVersion = 2;
  delete repository.releases;
  const tip = repository.branches.main;
  const migrated = migrateRepository(repository);
  assert.equal(migrated.schemaVersion, 3);
  assert.deepEqual(migrated.releases, {});
  assert.equal(migrated.branches.main, tip);
});

test('unsupported future schema is rejected', () => {
  const repository = repositoryWithAsset();
  repository.schemaVersion = 999;
  assert.throws(() => migrateRepository(repository), /unsupported schema/);
});

test('branch pointers to absent commits are rejected', () => {
  const repository = repositoryWithAsset();
  repository.branches.main = 'missing';
  assert.throws(() => validateRepository(repository), /points to missing commit/);
});

test('an inherited constructor branch cannot satisfy HEAD', () => {
  const repository = repositoryWithAsset();
  repository.head = 'constructor';
  assert.equal(Object.hasOwn(repository.branches, 'constructor'), false);
  assert.throws(() => validateRepository(repository), /invalid HEAD branch name|HEAD does not name/);
});

test('an inherited toString commit cannot satisfy a branch tip', () => {
  const repository = repositoryWithAsset();
  repository.branches.main = 'toString';
  assert.equal(Object.hasOwn(repository.commits, 'toString'), false);
  assert.throws(() => validateRepository(repository), /invalid commit ID|missing commit/);
});

test('an inherited __proto__ commit cannot satisfy a parent', () => {
  const repository = repositoryWithAsset();
  repository.commits[repository.branches.main].parents = ['__proto__'];
  assert.equal(Object.hasOwn(repository.commits, '__proto__'), false);
  assert.throws(() => validateRepository(repository), /invalid parent ID|missing parent/);
});

test('unsafe own branch and commit keys are rejected explicitly', () => {
  const branchRepository = repositoryWithAsset();
  branchRepository.branches.constructor = branchRepository.branches.main;
  assert.throws(() => validateRepository(branchRepository), /invalid branch name constructor/);

  const commitRepository = repositoryWithAsset();
  const existing = commitRepository.commits[commitRepository.branches.main];
  commitRepository.commits.constructor = { ...structuredClone(existing), id: 'constructor' };
  assert.throws(() => validateRepository(commitRepository), /invalid commit ID constructor/);
});

test('release tags must point to safe existing commits', () => {
  const repository = repositoryWithAsset();
  const tip = repository.branches.main;
  repository.releases.release_one = {
    id: 'release_one', name: 'Original', notes: '', commitId: tip, createdAt: new Date().toISOString(),
  };
  validateRepository(repository);
  repository.releases.release_one.commitId = 'missing';
  assert.throws(() => validateRepository(repository), /release release_one points to missing/);
});

test('unsafe release IDs and invalid timestamps are rejected', () => {
  const repository = repositoryWithAsset();
  const tip = repository.branches.main;
  repository.releases.constructor = {
    id: 'constructor', name: 'Unsafe', notes: '', commitId: tip, createdAt: new Date().toISOString(),
  };
  assert.throws(() => validateRepository(repository), /invalid release ID/);
  delete repository.releases.constructor;
  repository.releases.release_one = { id: 'release_one', name: 'Bad date', notes: '', commitId: tip, createdAt: 'not-a-date' };
  assert.throws(() => validateRepository(repository), /timestamp/);
});

test('missing commit parents are rejected', () => {
  const repository = repositoryWithAsset();
  repository.commits[repository.branches.main].parents = ['missing'];
  assert.throws(() => validateRepository(repository), /missing parent/);
});

test('commit graph cycles are rejected', () => {
  const repository = repositoryWithAsset();
  const id = repository.branches.main;
  repository.commits[id].parents = [id];
  assert.throws(() => validateRepository(repository), /cycle/);
});

test('clips without asset metadata are rejected', () => {
  const repository = repositoryWithAsset();
  delete repository.working.assets[HASH];
  assert.throws(() => validateRepository(repository), /missing asset metadata/);
});

test('asset reachability includes historical-only audio sources', () => {
  const repository = repositoryWithAsset();
  repository.working.tracks[0].clips = [];
  delete repository.working.assets[HASH];
  assert.deepEqual([...referencedAssetHashes(repository)], [HASH]);
});
