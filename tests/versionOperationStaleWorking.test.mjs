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

function seeded() {
  const repository = createRepository('Stale working state');
  const initial = createCommit(repository, 'Initial');
  return { repository, initial };
}

test('granular branch merge refuses working edits created after preview', () => {
  const { repository, initial } = seeded();
  createBranch(repository, 'incoming', initial.id);
  checkoutBranch(repository, 'incoming');
  repository.working.bpm = 96;
  createCommit(repository, 'Incoming tempo');
  checkoutBranch(repository, 'main');
  const preview = previewGranularBranchMerge(repository, 'incoming');
  repository.working.name = 'Uncommitted rename';
  assert.throws(() => commitGranularBranchMerge(repository, preview), /Working changes appeared/);
  assert.equal(repository.branches.main, initial.id);
  assert.equal(repository.working.name, 'Uncommitted rename');
});

test('apply and revert refuse working edits created after preview', () => {
  const { repository, initial } = seeded();
  createBranch(repository, 'source', initial.id);
  checkoutBranch(repository, 'source');
  repository.working.bpm = 90;
  const source = createCommit(repository, 'Slower');
  checkoutBranch(repository, 'main');

  for (const direction of ['apply', 'revert']) {
    const preview = previewVersionTransfer(repository, source.id, direction);
    repository.working.name = `Dirty ${direction}`;
    assert.throws(() => commitVersionTransfer(repository, preview), /Working changes appeared/);
    assert.equal(repository.working.name, `Dirty ${direction}`);
    repository.working = structuredClone(repository.commits[repository.branches.main].snapshot);
  }
});
