import test from 'node:test';
import assert from 'node:assert/strict';

import { createRepository, createTrack } from '../src/domain/model.js';
import {
  checkoutBranch,
  commitMerge,
  createBranch,
  createCommit,
  diffProjects,
  findMergeBase,
  firstParentHistory,
  headCommit,
  isDirty,
  previewMerge,
  restoreCommitToWorking,
} from '../src/domain/versionControl.js';
import { createReleaseTag } from '../src/domain/versionOperations.js';

function seededRepository() {
  const repo = createRepository('Test Song');
  const initial = createCommit(repo, 'Initial project');
  return { repo, initial };
}

test('initial commit makes the working tree clean', () => {
  const { repo, initial } = seededRepository();
  assert.equal(repo.branches.main, initial.id);
  assert.equal(isDirty(repo), false);
  repo.working.bpm = 98;
  assert.equal(isDirty(repo), true);
});

test('branch checkout restores branch-specific project state', () => {
  const { repo, initial } = seededRepository();
  createBranch(repo, 'alternate');
  checkoutBranch(repo, 'alternate');
  repo.working.bpm = 88;
  const alternateCommit = createCommit(repo, 'Slow version');

  checkoutBranch(repo, 'main');
  assert.equal(repo.working.bpm, 120);
  assert.equal(repo.branches.main, initial.id);

  checkoutBranch(repo, 'alternate');
  assert.equal(repo.working.bpm, 88);
  assert.equal(repo.branches.alternate, alternateCommit.id);
});

test('branch operations reject unsafe or inherited names before mutation', () => {
  const { repo } = seededRepository();
  const before = structuredClone(repo);
  for (const name of ['constructor', 'prototype', '__proto__']) {
    assert.throws(() => createBranch(repo, name), /Branch names/);
    assert.deepEqual(repo, before);
    assert.throws(() => checkoutBranch(repo, name), /does not exist or is unsafe/);
    assert.deepEqual(repo, before);
  }
  repo.head = 'constructor';
  assert.equal(headCommit(repo), null);
  assert.deepEqual(firstParentHistory(repo), []);
});

test('commit snapshots and historical restores normalize overlapping fades', () => {
  const { repo } = seededRepository();
  const hash = 'c'.repeat(64);
  repo.working.assets[hash] = { hash, name: 'fade.wav', duration: 2, size: 1, type: 'audio/wav', peaks: [] };
  repo.working.tracks[0].clips.push({
    id: 'faded_clip', assetHash: hash, name: 'Fade', start: 0, offset: 0, duration: 2,
    gain: 1, fadeIn: 2, fadeOut: 2,
  });
  const commit = createCommit(repo, 'Normalized fades');
  let clip = commit.snapshot.tracks[0].clips[0];
  assert.equal(clip.fadeIn + clip.fadeOut, clip.duration);

  commit.snapshot.tracks[0].clips[0].duration = 0.5;
  commit.snapshot.tracks[0].clips[0].fadeIn = 1;
  commit.snapshot.tracks[0].clips[0].fadeOut = 1;
  restoreCommitToWorking(repo, commit.id);
  clip = repo.working.tracks[0].clips[0];
  assert.equal(clip.fadeIn + clip.fadeOut, clip.duration);
});

test('restoring an old version changes only the working tree until committed', () => {
  const { repo, initial } = seededRepository();
  repo.working.bpm = 130;
  const newer = createCommit(repo, 'Faster');
  assert.equal(repo.branches.main, newer.id);

  restoreCommitToWorking(repo, initial.id);
  assert.equal(repo.working.bpm, 120);
  assert.equal(repo.branches.main, newer.id);
  assert.equal(isDirty(repo), true);
});

test('diffProjects reports tempo, tracks, and clip-level changes', () => {
  const { repo, initial } = seededRepository();
  const before = initial.snapshot;
  repo.working.bpm = 95;
  const track = createTrack('Bass');
  track.clips.push({
    id: 'clip_one',
    assetHash: 'hash',
    name: 'Bass take',
    start: 0,
    offset: 0,
    duration: 4,
    gain: 1,
  });
  repo.working.tracks.push(track);

  const labels = diffProjects(before, repo.working).map((item) => item.label);
  assert(labels.some((label) => label.includes('Tempo')));
  assert(labels.some((label) => label.includes('Added track: Bass')));
});

test('three-way merge auto-merges changes on independent tracks', () => {
  const { repo, initial } = seededRepository();
  const vocalId = repo.working.tracks[0].id;
  const drumId = repo.working.tracks[2].id;

  createBranch(repo, 'drum-work', initial.id);
  checkoutBranch(repo, 'drum-work');
  repo.working.tracks.find((track) => track.id === drumId).gain = 1.4;
  const drumCommit = createCommit(repo, 'Louder drums');

  checkoutBranch(repo, 'main');
  repo.working.tracks.find((track) => track.id === vocalId).pan = -0.25;
  const vocalCommit = createCommit(repo, 'Move vocals left');

  assert.equal(findMergeBase(repo, vocalCommit.id, drumCommit.id), initial.id);
  const preview = previewMerge(repo, 'drum-work');
  assert.equal(preview.conflicts.length, 0);
  const merged = commitMerge(repo, preview);
  assert.equal(merged.parents.length, 2);
  assert.equal(repo.working.tracks.find((track) => track.id === vocalId).pan, -0.25);
  assert.equal(repo.working.tracks.find((track) => track.id === drumId).gain, 1.4);
});

test('three-way merge flags overlapping edits to the same track', () => {
  const { repo, initial } = seededRepository();
  const vocalId = repo.working.tracks[0].id;

  createBranch(repo, 'alternate-vocal', initial.id);
  checkoutBranch(repo, 'alternate-vocal');
  repo.working.tracks.find((track) => track.id === vocalId).gain = 0.6;
  createCommit(repo, 'Quiet vocal');

  checkoutBranch(repo, 'main');
  repo.working.tracks.find((track) => track.id === vocalId).gain = 1.5;
  createCommit(repo, 'Loud vocal');

  const preview = previewMerge(repo, 'alternate-vocal');
  assert.equal(preview.conflicts.length, 1);
  assert.equal(preview.conflicts[0].path, `track:${vocalId}`);

  commitMerge(repo, preview, { [`track:${vocalId}`]: 'incoming' }, 'Choose alternate vocal');
  assert.equal(repo.working.tracks.find((track) => track.id === vocalId).gain, 0.6);
});

test('branches at the same tip cannot create a meaningless merge', () => {
  const { repo, initial } = seededRepository();
  createBranch(repo, 'same', initial.id);
  assert.throws(() => previewMerge(repo, 'same'), /same version/);
});

test('legacy merge preview rejects release-only durable revision changes and malformed identity', () => {
  const { repo, initial } = seededRepository();
  createBranch(repo, 'incoming', initial.id);
  checkoutBranch(repo, 'incoming');
  repo.working.bpm = 95;
  createCommit(repo, 'Incoming tempo');
  checkoutBranch(repo, 'main');

  repo.revision = 33;
  const preview = previewMerge(repo, 'incoming');
  assert.equal(preview.repositoryId, repo.id);
  assert.equal(preview.repositoryRevision, 33);
  const release = createReleaseTag(repo, { name: 'Intervening release', commitId: initial.id });
  assert.equal(repo.releases[release.id].commitId, initial.id);
  repo.revision = 34; // Simulate a successful IndexedDB write from another tab.
  const afterRelease = structuredClone(repo);

  assert.throws(() => commitMerge(repo, preview), /repository revision changed after the merge preview/i);
  assert.deepEqual(repo, afterRelease);

  const malformed = structuredClone(preview);
  delete malformed.repositoryRevision;
  assert.throws(() => commitMerge(repo, malformed), /repository revision changed after the merge preview/i);
  const foreign = { ...preview, repositoryId: 'another_repository' };
  assert.throws(() => commitMerge(repo, foreign), /open repository changed after the merge preview/i);
  assert.deepEqual(repo, afterRelease);
});

test('a stale merge preview cannot be committed after either branch advances', () => {
  const { repo, initial } = seededRepository();
  createBranch(repo, 'incoming', initial.id);
  checkoutBranch(repo, 'incoming');
  repo.working.bpm = 100;
  createCommit(repo, 'Incoming change');
  checkoutBranch(repo, 'main');
  const preview = previewMerge(repo, 'incoming');
  checkoutBranch(repo, 'incoming');
  repo.working.name = 'Advanced incoming';
  createCommit(repo, 'Advance incoming');
  checkoutBranch(repo, 'main');
  assert.throws(() => commitMerge(repo, preview), /advanced/);
});
