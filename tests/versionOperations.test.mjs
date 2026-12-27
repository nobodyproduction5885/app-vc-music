import test from 'node:test';
import assert from 'node:assert/strict';

import { createProject, createRepository, createTrack } from '../src/domain/model.js';
import { validateRepository } from '../src/domain/repositoryIntegrity.js';
import { checkoutBranch, createBranch, createCommit } from '../src/domain/versionControl.js';
import {
  applyGranularResolutions,
  buildVersionGraph,
  commitGranularBranchMerge,
  commitVersionTransfer,
  compareSavedVersions,
  createReleaseTag,
  deleteReleaseTag,
  granularMergeProjects,
  previewGranularBranchMerge,
  previewVersionTransfer,
} from '../src/domain/versionOperations.js';

function repository() {
  const repo = createRepository('Version Lab');
  const initial = createCommit(repo, 'Initial');
  return { repo, initial };
}

function projectWithSharedClip() {
  const project = createProject('Merge');
  const hash = 'a'.repeat(64);
  project.assets[hash] = { hash, name: 'source.wav', duration: 10 };
  project.tracks = [{ id: 'track_a', name: 'Vocals', gain: 1, pan: 0, mute: false, solo: false, clips: [{ id: 'clip_a', assetHash: hash, name: 'Take', start: 0, offset: 0, duration: 5, gain: 1, fadeIn: 0, fadeOut: 0 }] }];
  return project;
}

function projectWithTrackOrder(ids) {
  const project = createProject('Order conflict');
  project.tracks = ids.map((id) => ({ ...createTrack(id.toUpperCase()), id }));
  return project;
}

function ids(project) {
  return project.tracks.map((track) => track.id);
}

test('granular merge combines independent mixer and clip fields', () => {
  const base = projectWithSharedClip();
  const current = structuredClone(base);
  const incoming = structuredClone(base);
  current.tracks[0].pan = -0.4;
  incoming.tracks[0].clips[0].gain = 0.6;
  const preview = granularMergeProjects(base, current, incoming);
  assert.equal(preview.conflicts.length, 0);
  assert.equal(preview.merged.tracks[0].pan, -0.4);
  assert.equal(preview.merged.tracks[0].clips[0].gain, 0.6);
});

test('same-field edits create one explicit semantic conflict', () => {
  const base = projectWithSharedClip();
  const current = structuredClone(base);
  const incoming = structuredClone(base);
  current.tracks[0].clips[0].start = 1;
  incoming.tracks[0].clips[0].start = 2;
  const preview = granularMergeProjects(base, current, incoming);
  assert.equal(preview.conflicts.length, 1);
  assert.match(preview.conflicts[0].path, /field:start/);
  const resolved = applyGranularResolutions(preview, { [preview.conflicts[0].path]: 'incoming' });
  assert.equal(resolved.tracks[0].clips[0].start, 2);
});

test('delete-versus-modify remains a coarse explicit conflict', () => {
  const base = projectWithSharedClip();
  const current = structuredClone(base);
  const incoming = structuredClone(base);
  current.tracks = [];
  incoming.tracks[0].gain = 1.5;
  const preview = granularMergeProjects(base, current, incoming);
  assert.equal(preview.conflicts.length, 1);
  assert.equal(preview.conflicts[0].target.kind, 'track');
});

test('delete-versus-modify preserves current track order when current retains the track', () => {
  const base = projectWithTrackOrder(['a', 'b']);
  const current = structuredClone(base);
  current.tracks[0].gain = 1.25;
  const incoming = structuredClone(base);
  incoming.tracks = [incoming.tracks[1]];
  const preview = granularMergeProjects(base, current, incoming);
  const conflict = preview.conflicts.find((item) => item.target.kind === 'track');
  assert(conflict);
  assert.equal(preview.conflicts.some((item) => item.path === 'order:tracks'), false);
  assert.deepEqual(ids(applyGranularResolutions(preview, { [conflict.path]: 'current' })), ['a', 'b']);
  assert.deepEqual(ids(applyGranularResolutions(preview, { [conflict.path]: 'incoming' })), ['b']);
});

test('delete-versus-modify restores an incoming track at its incoming/base position', () => {
  const base = projectWithTrackOrder(['a', 'b']);
  const current = structuredClone(base);
  current.tracks = [current.tracks[1]];
  const incoming = structuredClone(base);
  incoming.tracks[0].gain = 1.25;
  const preview = granularMergeProjects(base, current, incoming);
  const conflict = preview.conflicts.find((item) => item.target.kind === 'track');
  assert(conflict);
  assert.equal(preview.conflicts.some((item) => item.path === 'order:tracks'), false);
  assert.deepEqual(ids(applyGranularResolutions(preview, { [conflict.path]: 'current' })), ['b']);
  assert.deepEqual(ids(applyGranularResolutions(preview, { [conflict.path]: 'incoming' })), ['a', 'b']);
});

test('delete-versus-modify keeps unrelated tracks and a retained middle track in place', () => {
  const base = projectWithTrackOrder(['a', 'b', 'c']);
  const current = structuredClone(base);
  current.tracks[1].gain = 1.25;
  const incoming = structuredClone(base);
  incoming.tracks = [incoming.tracks[0], incoming.tracks[2]];
  const preview = granularMergeProjects(base, current, incoming);
  const conflict = preview.conflicts.find((item) => item.target.trackId === 'b');
  assert(conflict);
  assert.deepEqual(ids(applyGranularResolutions(preview, { [conflict.path]: 'current' })), ['a', 'b', 'c']);
  assert.deepEqual(ids(applyGranularResolutions(preview, { [conflict.path]: 'incoming' })), ['a', 'c']);
});

test('whole track and clip conflicts replace existing entities in place', () => {
  const base = projectWithTrackOrder(['a', 'b']);
  const current = structuredClone(base);
  current.tracks.splice(1, 0, { ...createTrack('Shared addition'), id: 'shared' });
  const incoming = structuredClone(base);
  incoming.tracks.splice(1, 0, { ...createTrack('Different shared addition'), id: 'shared', gain: 1.5 });
  const trackPreview = granularMergeProjects(base, current, incoming);
  const trackConflict = trackPreview.conflicts.find((item) => item.target.kind === 'track' && item.target.trackId === 'shared');
  assert(trackConflict);
  assert.deepEqual(ids(applyGranularResolutions(trackPreview, { [trackConflict.path]: 'incoming' })), ['a', 'shared', 'b']);

  const clipBase = projectWithSharedClip();
  const second = { ...structuredClone(clipBase.tracks[0].clips[0]), id: 'clip_b', name: 'Second' };
  clipBase.tracks[0].clips.push(second);
  const clipCurrent = structuredClone(clipBase);
  clipCurrent.tracks[0].clips.splice(1, 0, { ...structuredClone(second), id: 'clip_shared', name: 'Current shared' });
  const clipIncoming = structuredClone(clipBase);
  clipIncoming.tracks[0].clips.splice(1, 0, { ...structuredClone(second), id: 'clip_shared', name: 'Incoming shared', gain: 0.5 });
  const clipPreview = granularMergeProjects(clipBase, clipCurrent, clipIncoming);
  const clipConflict = clipPreview.conflicts.find((item) => item.target.kind === 'clip' && item.target.clipId === 'clip_shared');
  assert(clipConflict);
  const resolved = applyGranularResolutions(clipPreview, { [clipConflict.path]: 'incoming' });
  assert.deepEqual(resolved.tracks[0].clips.map((clip) => clip.id), ['clip_a', 'clip_shared', 'clip_b']);
});

test('resolving track order preserves tracks already merged from either side', () => {
  const base = createProject('Order');
  base.tracks = [
    { ...createTrack('A'), id: 'a' },
    { ...createTrack('B'), id: 'b' },
    { ...createTrack('C'), id: 'c' },
  ];
  const current = structuredClone(base);
  current.tracks = [current.tracks[1], current.tracks[0], current.tracks[2]];
  current.tracks.push({ ...createTrack('Current addition'), id: 'current_added' });
  const incoming = structuredClone(base);
  incoming.tracks = [incoming.tracks[0], incoming.tracks[2], incoming.tracks[1]];
  incoming.tracks.push({ ...createTrack('Incoming addition'), id: 'incoming_added' });
  const preview = granularMergeProjects(base, current, incoming);
  const orderConflict = preview.conflicts.find((conflict) => conflict.path === 'order:tracks');
  assert(orderConflict);
  const expected = new Set(['a', 'b', 'c', 'current_added', 'incoming_added']);
  const currentResolved = applyGranularResolutions(preview, { 'order:tracks': 'current' });
  const incomingResolved = applyGranularResolutions(preview, { 'order:tracks': 'incoming' });
  assert.deepEqual(new Set(currentResolved.tracks.map((track) => track.id)), expected);
  assert.deepEqual(new Set(incomingResolved.tracks.map((track) => track.id)), expected);
  assert.deepEqual(currentResolved.tracks.map((track) => track.id), ['b', 'incoming_added', 'a', 'c', 'current_added']);
  assert.deepEqual(incomingResolved.tracks.map((track) => track.id), ['a', 'c', 'current_added', 'b', 'incoming_added']);
});

test('branch merge uses granular semantics and creates two parents', () => {
  const { repo, initial } = repository();
  const trackId = repo.working.tracks[0].id;
  createBranch(repo, 'incoming', initial.id);
  checkoutBranch(repo, 'incoming');
  repo.working.tracks[0].gain = 1.4;
  const incoming = createCommit(repo, 'Gain change');
  checkoutBranch(repo, 'main');
  repo.working.tracks[0].pan = -0.3;
  const current = createCommit(repo, 'Pan change');
  const preview = previewGranularBranchMerge(repo, 'incoming');
  assert.equal(preview.conflicts.length, 0);
  const merged = commitGranularBranchMerge(repo, preview);
  assert.deepEqual(merged.parents, [current.id, incoming.id]);
  assert.equal(repo.working.tracks.find((track) => track.id === trackId).gain, 1.4);
  assert.equal(repo.working.tracks.find((track) => track.id === trackId).pan, -0.3);
  const graph = buildVersionGraph(repo);
  assert.deepEqual(graph.edges.filter((edge) => edge.from === merged.id).map((edge) => edge.parentIndex), [0, 1]);
});

test('selective apply transfers one commit delta and revert applies its inverse', () => {
  const { repo, initial } = repository();
  createBranch(repo, 'source', initial.id);
  checkoutBranch(repo, 'source');
  repo.working.bpm = 90;
  const slower = createCommit(repo, 'Slower');
  checkoutBranch(repo, 'main');
  const applyPreview = previewVersionTransfer(repo, slower.id, 'apply');
  const applied = commitVersionTransfer(repo, applyPreview);
  assert.equal(repo.working.bpm, 90);
  const revertPreview = previewVersionTransfer(repo, applied.id, 'revert');
  commitVersionTransfer(repo, revertPreview);
  assert.equal(repo.working.bpm, 120);
});

test('stale transfer preview is rejected after the current branch advances', () => {
  const { repo, initial } = repository();
  createBranch(repo, 'source', initial.id);
  checkoutBranch(repo, 'source');
  repo.working.bpm = 100;
  const source = createCommit(repo, 'Source');
  checkoutBranch(repo, 'main');
  const preview = previewVersionTransfer(repo, source.id, 'apply');
  repo.working.name = 'Advanced';
  createCommit(repo, 'Advance');
  assert.throws(() => commitVersionTransfer(repo, preview), /advanced/);
});

test('granular merge preview rejects a release-only durable revision change without mutation', () => {
  const { repo, initial } = repository();
  createBranch(repo, 'incoming', initial.id);
  checkoutBranch(repo, 'incoming');
  repo.working.bpm = 95;
  const incoming = createCommit(repo, 'Incoming tempo change');
  checkoutBranch(repo, 'main');

  repo.revision = 33;
  const preview = previewGranularBranchMerge(repo, 'incoming');
  assert.equal(preview.repositoryRevision, 33);
  const release = createReleaseTag(repo, { name: 'Intervening release', commitId: initial.id });
  assert.equal(repo.releases[release.id].commitId, initial.id);
  repo.revision = 34; // Simulate tab B's successful durable save, which advances the revision.
  const afterRelease = structuredClone(repo);
  assert.equal(repo.branches.main, initial.id);
  assert.equal(repo.branches.incoming, incoming.id);

  assert.throws(() => commitGranularBranchMerge(repo, preview), /repository revision changed after preview/i);
  assert.deepEqual(repo, afterRelease);
});

for (const direction of ['apply', 'revert']) {
  test(`${direction} preview rejects a release-only durable revision change without mutation`, () => {
    const { repo, initial } = repository();
    createBranch(repo, 'source', initial.id);
    checkoutBranch(repo, 'source');
    repo.working.bpm = 95;
    const source = createCommit(repo, 'Source tempo change');
    checkoutBranch(repo, 'main');
    repo.working.bpm = 140;
    createCommit(repo, 'Current tempo change');

    repo.revision = 33;
    const preview = previewVersionTransfer(repo, source.id, direction);
    assert.equal(preview.repositoryRevision, 33);
    const release = createReleaseTag(repo, { name: 'Intervening release', commitId: initial.id });
    assert.equal(repo.releases[release.id].commitId, initial.id);
    repo.revision = 34; // Simulate a distinct tab persisting the release.
    const afterRelease = structuredClone(repo);

    assert.throws(() => commitVersionTransfer(repo, preview), /repository revision changed after preview/i);
    assert.deepEqual(repo, afterRelease);
  });
}

test('granular version previews without revision identity fail closed', () => {
  const { repo, initial } = repository();
  createBranch(repo, 'incoming', initial.id);
  checkoutBranch(repo, 'incoming');
  repo.working.bpm = 95;
  const incoming = createCommit(repo, 'Incoming tempo');
  checkoutBranch(repo, 'main');

  const preview = previewGranularBranchMerge(repo, 'incoming');
  const malformed = structuredClone(preview);
  delete malformed.repositoryRevision;
  const original = structuredClone(repo);
  assert.throws(() => commitGranularBranchMerge(repo, malformed), /repository revision changed after preview/i);
  assert.deepEqual(repo, original);

  const transferPreview = previewVersionTransfer(repo, incoming.id, 'apply');
  const malformedTransfer = structuredClone(transferPreview);
  delete malformedTransfer.repositoryRevision;
  assert.throws(() => commitVersionTransfer(repo, malformedTransfer), /repository revision changed after preview/i);
  assert.deepEqual(repo, original);
});

test('local release tags point to immutable commits and validate', () => {
  const { repo, initial } = repository();
  const release = createReleaseTag(repo, { name: 'Original release', commitId: initial.id, notes: 'First local tag' });
  assert.equal(repo.releases[release.id].commitId, initial.id);
  validateRepository(repo);
  assert.throws(() => createReleaseTag(repo, { name: 'original RELEASE', commitId: initial.id }), /already exists/);
  assert.throws(() => createReleaseTag(repo, { name: 'Long notes', commitId: initial.id, notes: 'x'.repeat(2001) }), /at most 2000/);
  deleteReleaseTag(repo, release.id);
  assert.deepEqual(repo.releases, {});
});

test('version graph includes branch and release labels', () => {
  const { repo, initial } = repository();
  createReleaseTag(repo, { name: 'v0', commitId: initial.id });
  createBranch(repo, 'alternate', initial.id);
  const graph = buildVersionGraph(repo);
  const node = graph.nodes.find((item) => item.id === initial.id);
  assert(node.branches.includes('main'));
  assert(node.branches.includes('alternate'));
  assert(node.releases.includes('v0'));
  assert.equal(graph.laneCount >= 1, true);
});

test('version graph keeps equal timestamps and release labels deterministic', () => {
  const { repo, initial } = repository();
  repo.working.bpm = 96;
  const tempo = createCommit(repo, 'Tempo');
  const timestamp = '2026-01-01T00:00:00.000Z';
  repo.commits[initial.id].createdAt = timestamp;
  repo.commits[tempo.id].createdAt = timestamp;
  const zulu = createReleaseTag(repo, { name: 'Zulu', commitId: tempo.id });
  const alpha = createReleaseTag(repo, { name: 'Alpha', commitId: tempo.id });
  repo.releases[zulu.id].createdAt = timestamp;
  repo.releases[alpha.id].createdAt = timestamp;

  const graph = buildVersionGraph(repo);
  assert.deepEqual(graph.nodes.map((node) => node.id), [initial.id, tempo.id].sort());
  assert.deepEqual(graph.nodes.find((node) => node.id === tempo.id).releases, ['Alpha', 'Zulu']);
});

test('arbitrary saved-version compare returns music-aware changes', () => {
  const { repo, initial } = repository();
  repo.working.bpm = 96;
  const next = createCommit(repo, 'Tempo');
  const changes = compareSavedVersions(repo, initial.id, next.id);
  assert(changes.some((change) => change.label.includes('Tempo')));
});
