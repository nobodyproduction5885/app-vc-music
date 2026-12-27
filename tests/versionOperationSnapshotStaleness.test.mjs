import test from 'node:test';
import assert from 'node:assert/strict';

import { createRepository } from '../src/domain/model.js';
import { checkoutBranch, createBranch, createCommit } from '../src/domain/versionControl.js';
import {
  commitGranularBranchMerge,
  commitVersionTransfer,
  previewGranularBranchMerge,
  previewVersionTransfer,
} from '../src/domain/versionOperations.js';

function branchFixture() {
  const repository = createRepository('Snapshot stale');
  const initial = createCommit(repository, 'Initial');
  createBranch(repository, 'incoming', initial.id);
  checkoutBranch(repository, 'incoming');
  repository.working.bpm = 96;
  createCommit(repository, 'Incoming');
  checkoutBranch(repository, 'main');
  return repository;
}

test('branch merge rejects same-ID current or incoming snapshot replacement', () => {
  const repository = branchFixture();
  const preview = previewGranularBranchMerge(repository, 'incoming');

  const currentChanged = structuredClone(repository);
  currentChanged.commits[preview.currentTip].snapshot.name = 'Replaced current snapshot';
  currentChanged.working = structuredClone(currentChanged.commits[preview.currentTip].snapshot);
  assert.throws(() => commitGranularBranchMerge(currentChanged, preview), /current saved version changed/);

  const incomingChanged = structuredClone(repository);
  incomingChanged.commits[preview.incomingTip].snapshot.name = 'Replaced incoming snapshot';
  assert.throws(() => commitGranularBranchMerge(incomingChanged, preview), /incoming saved version changed/);
});

test('version transfer rejects same-ID source or parent snapshot replacement', () => {
  const repository = branchFixture();
  const source = repository.branches.incoming;
  const preview = previewVersionTransfer(repository, source, 'apply');

  const sourceChanged = structuredClone(repository);
  sourceChanged.commits[preview.sourceCommitId].snapshot.name = 'Replaced source snapshot';
  assert.throws(() => commitVersionTransfer(sourceChanged, preview), /source saved version changed/);

  const parentChanged = structuredClone(repository);
  parentChanged.commits[preview.sourceParentId].snapshot.name = 'Replaced parent snapshot';
  assert.throws(() => commitVersionTransfer(parentChanged, preview), /source parent changed/);
});

test('version transfer rejects a changed first-parent relationship even when snapshots still match', () => {
  const repository = branchFixture();
  const source = repository.branches.incoming;
  const preview = previewVersionTransfer(repository, source, 'apply');
  const changed = structuredClone(repository);
  const equivalentParentId = 'commit_equivalent_parent';
  changed.commits[equivalentParentId] = {
    ...structuredClone(changed.commits[preview.sourceParentId]),
    id: equivalentParentId,
    parents: [],
  };
  changed.commits[preview.sourceCommitId].parents[0] = equivalentParentId;

  assert.throws(() => commitVersionTransfer(changed, preview), /source parent changed/);
});

test('branch merge rejects same-ID ancestry replacement', () => {
  const repository = branchFixture();
  const preview = previewGranularBranchMerge(repository, 'incoming');
  const changed = structuredClone(repository);
  changed.commits[preview.incomingTip].parents = [];
  assert.throws(() => commitGranularBranchMerge(changed, preview), /ancestry changed/);
});
