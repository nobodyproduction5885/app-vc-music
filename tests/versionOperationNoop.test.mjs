import test from 'node:test';
import assert from 'node:assert/strict';

import { createRepository } from '../src/domain/model.js';
import { checkoutBranch, createBranch, createCommit } from '../src/domain/versionControl.js';
import { commitVersionTransfer, previewVersionTransfer } from '../src/domain/versionOperations.js';

function sourceVariation(sourceBpm, currentBpm = 120) {
  const repository = createRepository('No-op transfer');
  const initial = createCommit(repository, 'Initial');
  createBranch(repository, 'source', initial.id);
  checkoutBranch(repository, 'source');
  repository.working.bpm = sourceBpm;
  const source = createCommit(repository, 'Source tempo');
  checkoutBranch(repository, 'main');
  if (currentBpm !== 120) {
    repository.working.bpm = currentBpm;
    createCommit(repository, 'Current tempo');
  }
  return { repository, initial, source };
}

test('apply rejects a saved version whose result already matches the current saved version', () => {
  const { repository, source } = sourceVariation(96, 96);
  const tip = repository.branches.main;
  const preview = previewVersionTransfer(repository, source.id, 'apply');

  assert.throws(() => commitVersionTransfer(repository, preview), /would not change the current saved version/);
  assert.equal(repository.branches.main, tip);
  assert.deepEqual(repository.working, repository.commits[tip].snapshot);
});

test('revert rejects a saved version whose inverse leaves the current saved version unchanged', () => {
  const { repository, initial, source } = sourceVariation(96);
  const preview = previewVersionTransfer(repository, source.id, 'revert');

  assert.throws(() => commitVersionTransfer(repository, preview), /would not change the current saved version/);
  assert.equal(repository.branches.main, initial.id);
  assert.deepEqual(repository.working, repository.commits[initial.id].snapshot);
});

test('resolving every transfer conflict to current rejects a meaningless saved version', () => {
  const { repository, source } = sourceVariation(96, 110);
  const tip = repository.branches.main;
  const preview = previewVersionTransfer(repository, source.id, 'apply');
  assert.equal(preview.conflicts.length, 1);

  assert.throws(
    () => commitVersionTransfer(repository, preview, { [preview.conflicts[0].path]: 'current' }),
    /would not change the current saved version/,
  );
  assert.equal(repository.branches.main, tip);
  assert.deepEqual(repository.working, repository.commits[tip].snapshot);
});

test('all-current apply resolutions cannot create an order-only saved version after a delete-versus-modify conflict', () => {
  const repository = createRepository('Order no-op transfer');
  repository.working.tracks = [
    { id: 'a', name: 'A', gain: 1, pan: 0, mute: false, solo: false, clips: [] },
    { id: 'b', name: 'B', gain: 1, pan: 0, mute: false, solo: false, clips: [] },
  ];
  const initial = createCommit(repository, 'Initial');
  createBranch(repository, 'source', initial.id);
  checkoutBranch(repository, 'source');
  repository.working.tracks = [repository.working.tracks[1]];
  const source = createCommit(repository, 'Delete A');
  checkoutBranch(repository, 'main');
  repository.working.tracks[0].gain = 1.25;
  const current = createCommit(repository, 'Modify A');
  const preview = previewVersionTransfer(repository, source.id, 'apply');
  const conflict = preview.conflicts.find((item) => item.target.kind === 'track');
  assert(conflict);
  assert.equal(preview.conflicts.some((item) => item.path === 'order:tracks'), false);

  assert.throws(
    () => commitVersionTransfer(repository, preview, { [conflict.path]: 'current' }),
    /would not change the current saved version/,
  );
  assert.equal(repository.branches.main, current.id);
  assert.deepEqual(repository.working.tracks.map((track) => track.id), ['a', 'b']);
});

test('all-current revert resolutions cannot create an order-only saved version after a delete-versus-modify conflict', () => {
  const repository = createRepository('Order no-op revert');
  repository.working.tracks = [
    { id: 'a', name: 'A', gain: 1, pan: 0, mute: false, solo: false, clips: [] },
    { id: 'b', name: 'B', gain: 1, pan: 0, mute: false, solo: false, clips: [] },
  ];
  const initial = createCommit(repository, 'Initial');
  createBranch(repository, 'source', initial.id);
  checkoutBranch(repository, 'source');
  repository.working.tracks = [repository.working.tracks[1]];
  const source = createCommit(repository, 'Delete A');
  checkoutBranch(repository, 'main');
  repository.working.tracks[0].gain = 1.25;
  const current = createCommit(repository, 'Modify A');
  const preview = previewVersionTransfer(repository, source.id, 'revert');
  const conflict = preview.conflicts.find((item) => item.target.kind === 'track');
  assert(conflict);
  assert.equal(preview.conflicts.some((item) => item.path === 'order:tracks'), false);

  assert.throws(
    () => commitVersionTransfer(repository, preview, { [conflict.path]: 'current' }),
    /would not change the current saved version/,
  );
  assert.equal(repository.branches.main, current.id);
  assert.deepEqual(repository.working.tracks.map((track) => track.id), ['a', 'b']);
});
