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

function mergeFixture() {
  const repository = createRepository('Identity');
  const initial = createCommit(repository, 'Initial');
  createBranch(repository, 'incoming', initial.id);
  checkoutBranch(repository, 'incoming');
  repository.working.bpm = 96;
  createCommit(repository, 'Incoming');
  checkoutBranch(repository, 'main');
  return repository;
}

test('branch merge preview is bound to one repository identity', () => {
  const repository = mergeFixture();
  const preview = previewGranularBranchMerge(repository, 'incoming');
  const replacement = structuredClone(repository);
  replacement.id = 'repo_replaced';
  assert.throws(() => commitGranularBranchMerge(replacement, preview), /repository changed/);
  assert.equal(replacement.branches.main, repository.branches.main);
});

test('apply and revert previews are bound to one repository identity', () => {
  const repository = mergeFixture();
  const source = repository.branches.incoming;
  for (const direction of ['apply', 'revert']) {
    const preview = previewVersionTransfer(repository, source, direction);
    const replacement = structuredClone(repository);
    replacement.id = `repo_replaced_${direction}`;
    assert.throws(() => commitVersionTransfer(replacement, preview), /repository changed/);
    assert.equal(replacement.branches.main, repository.branches.main);
  }
});
