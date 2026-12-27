import test from 'node:test';
import assert from 'node:assert/strict';
import { createRepository, createTrack, deepClone, getFreshRepositoryProject } from '../src/domain/model.js';
import { createBranch, createCommit, restoreCommitToWorking, stableStringify } from '../src/domain/versionControl.js';
import { applyStemImport, canReplaceStarterTracks, planStemImport } from '../src/domain/stemImport.js';
import { createWorkingHistory, recordWorkingSnapshot, undoWorkingSnapshot } from '../src/domain/timelineEditing.js';
import { exportPortableRepository, preparePortableImport, sha256Blob } from '../src/storage/indexedDb.js';

function freshRepository() {
  const repository = createRepository();
  const initial = createCommit(repository, 'Initial project');
  repository.revision = 1; // The successful initialization save.
  return { repository, initial };
}

const prepared = [
  { file: { name: '10_Bass.wav', type: 'audio/wav', size: 60 }, hash: 'b'.repeat(64), analysis: { duration: 1, peaks: [0.2] } },
  { file: { name: '02_Drums.wav', type: 'audio/wav', size: 60 }, hash: 'a'.repeat(64), analysis: { duration: 1, peaks: [0.4] } },
];

test('only untouched first-save repositories created in this session can replace starter tracks', () => {
  const { repository } = freshRepository();
  assert.equal(canReplaceStarterTracks(repository), true);
  assert.equal(canReplaceStarterTracks(deepClone(repository)), false);
  assert.equal(canReplaceStarterTracks(JSON.parse(JSON.stringify(repository))), false);
  const exposed = getFreshRepositoryProject(repository);
  exposed.tracks.length = 0;
  assert.equal(canReplaceStarterTracks(repository), true, 'callers cannot mutate creation provenance');
});

test('cancel leaves the complete repository unchanged, including revision and immutable history', () => {
  const { repository } = freshRepository();
  const before = stableStringify(repository);
  assert.equal(applyStemImport(repository, prepared, planStemImport(repository), 'cancel'), null);
  assert.equal(stableStringify(repository), before);
  assert.equal(canReplaceStarterTracks(repository), true);
});

for (const choice of ['replace', 'append']) {
  test(`${choice} imports naturally ordered aligned tracks and preserves every saved version and tip`, () => {
    const { repository, initial } = freshRepository();
    const history = deepClone(repository.commits);
    const branches = deepClone(repository.branches);
    const starters = deepClone(repository.working.tracks);
    const selected = applyStemImport(repository, prepared, planStemImport(repository), choice);
    assert.equal(repository.working.tracks.length, choice === 'replace' ? 2 : 5);
    if (choice === 'append') assert.deepEqual(repository.working.tracks.slice(0, 3), starters);
    const imported = repository.working.tracks.slice(-2);
    assert.deepEqual(imported.map((track) => track.name), ['Drums', 'Bass']);
    assert.deepEqual(imported.map((track) => track.clips[0].assetHash), [prepared[1].hash, prepared[0].hash]);
    for (const track of imported) {
      assert.equal(track.clips.length, 1);
      assert.equal(track.clips[0].start, 0);
      assert.equal(track.clips[0].offset, 0);
      assert.equal(track.clips[0].duration, 1);
      assert.ok(!starters.some((starter) => starter.id === track.id));
    }
    assert.deepEqual(selected, { trackId: imported[1].id, clipId: imported[1].clips[0].id });
    assert.deepEqual(repository.commits, history);
    assert.deepEqual(repository.branches, branches);
    assert.deepEqual(repository.commits[initial.id].snapshot.tracks, starters);
    assert.equal(repository.revision, 1, 'domain mutation does not bypass the persistence revision boundary');
  });
}

const protectedEdits = [
  ['rename', (r) => { r.working.tracks[0].name = 'My vocals'; }],
  ['gain', (r) => { r.working.tracks[0].gain = 0.5; }],
  ['pan', (r) => { r.working.tracks[0].pan = 0.5; }],
  ['mute', (r) => { r.working.tracks[0].mute = true; }],
  ['solo', (r) => { r.working.tracks[0].solo = true; }],
  ['order', (r) => { r.working.tracks.reverse(); }],
  ['same-name replacement', (r) => { r.working.tracks[0] = createTrack('Vocals'); }],
  ['added empty track', (r) => { r.working.tracks.push(createTrack('Drums')); }],
  ['deleted track', (r) => { r.working.tracks.pop(); }],
  ['project metadata', (r) => { r.working.bpm = 140; }],
  ['populated track', (r) => {
    applyStemImport(r, prepared, planStemImport(r), 'append');
  }],
];

for (const [label, edit] of protectedEdits) {
  test(`replacement protects ${label}; append preserves all existing tracks`, () => {
    const { repository } = freshRepository();
    edit(repository);
    const before = deepClone(repository);
    const plan = planStemImport(repository);
    assert.equal(plan.canReplace, false);
    assert.throws(() => applyStemImport(repository, prepared, plan, 'replace'), /protected/);
    assert.deepEqual(repository, before);
    applyStemImport(repository, prepared, plan, 'append');
    assert.deepEqual(repository.working.tracks.slice(0, before.working.tracks.length), before.working.tracks);
    assert.deepEqual(repository.commits, before.commits);
  });
}

test('undo to identical starter content cannot renew replacement eligibility', () => {
  const { repository } = freshRepository();
  const workingHistory = createWorkingHistory(repository.working);
  repository.working.tracks[0].name = 'Edited';
  recordWorkingSnapshot(workingHistory, repository.working);
  repository.revision += 1;
  repository.working = undoWorkingSnapshot(workingHistory);
  repository.revision += 1;
  assert.deepEqual(repository.working, getFreshRepositoryProject(repository));
  assert.equal(canReplaceStarterTracks(repository), false);
});

test('restoring the initial version after an imported version protects history and its source references', () => {
  const { repository, initial } = freshRepository();
  applyStemImport(repository, prepared, planStemImport(repository), 'replace');
  const imported = createCommit(repository, 'Imported stems');
  createBranch(repository, 'stems', imported.id);
  restoreCommitToWorking(repository, initial.id);
  const before = deepClone(repository);
  const plan = planStemImport(repository);
  assert.equal(plan.canReplace, false, 'even if a caller has not advanced revision yet');
  assert.throws(() => applyStemImport(repository, prepared, plan, 'replace'), /protected/);
  applyStemImport(repository, prepared, plan, 'append');
  assert.deepEqual(repository.commits, before.commits);
  assert.deepEqual(repository.branches, before.branches);
  assert.equal(repository.branches.main, imported.id, 'restore/import never silently moves a tip');
  assert.deepEqual(repository.commits[initial.id], initial);
});

test('a portable restore of even the pristine initial project cannot claim fresh creation provenance', async () => {
  const { repository } = freshRepository();
  const text = await exportPortableRepository(repository, { getAssetBlob: async () => null });
  const restored = (await preparePortableImport(text)).repository;
  assert.equal(canReplaceStarterTracks(restored), false);
  assert.throws(() => applyStemImport(restored, prepared, planStemImport(restored), 'replace'), /protected/);
});

for (const [label, change] of [
  ['working edit', (r) => { r.working.tracks[0].gain = 0.8; }],
  ['revision', (r) => { r.revision += 1; }],
  ['new version', (r) => { createCommit(r, 'Saved again'); }],
  ['variation', (r) => { createBranch(r, 'another'); }],
  ['repository identity', (r) => { r.id = 'repo_replaced'; }],
]) {
  test(`a ${label} invalidates a pending import before any track is changed`, () => {
    for (const choice of ['replace', 'append']) {
      const { repository } = freshRepository();
      const plan = planStemImport(repository);
      change(repository);
      const before = deepClone(repository);
      assert.throws(() => applyStemImport(repository, prepared, plan, choice), /project changed/);
      assert.deepEqual(repository, before);
    }
  });
}

test('malformed or empty prepared batches fail before removing any starter tracks', () => {
  for (const batch of [[], [...prepared, { ...prepared[0], hash: 'not-a-hash' }],
    [{ ...prepared[0], analysis: { duration: NaN } }]]) {
    const { repository } = freshRepository();
    const before = deepClone(repository);
    assert.throws(() => applyStemImport(repository, batch, planStemImport(repository), 'replace'));
    assert.deepEqual(repository, before);
  }
});

test('import, saved history and portable restoration retain exact source bytes and SHA-256 identity', async () => {
  const { repository, initial } = freshRepository();
  // Identity fixtures, not audio-decoder or listening acceptance.
  const files = [new File(['unaltered source A'], '02_Drums.wav', { type: 'audio/wav' }),
    new File(['unaltered source B'], '10_Bass.wav', { type: 'audio/wav' })];
  const sources = await Promise.all(files.map(async (file) => ({ file, hash: await sha256Blob(file), analysis: { duration: 1, peaks: [] } })));
  const blobs = new Map(sources.map(({ hash, file }) => [hash, file]));
  applyStemImport(repository, sources, planStemImport(repository), 'replace');
  const imported = createCommit(repository, 'Import verified sources');
  restoreCommitToWorking(repository, initial.id);
  const text = await exportPortableRepository(repository, { getAssetBlob: async (hash) => blobs.get(hash) });
  const restored = await preparePortableImport(text);
  assert.deepEqual(restored.repository.commits[imported.id], imported);
  assert.deepEqual(restored.repository.commits[initial.id], initial);
  assert.equal(restored.assetBlobs.size, 2);
  for (const { file, hash } of sources) {
    assert.equal(await sha256Blob(restored.assetBlobs.get(hash)), hash);
    assert.deepEqual(await restored.assetBlobs.get(hash).arrayBuffer(), await file.arrayBuffer());
  }
  const originalMetadata = deepClone(repository.working.assets);
  applyStemImport(repository, sources, planStemImport(repository), 'append');
  assert.deepEqual(repository.commits[imported.id], imported);
  for (const [hash, value] of Object.entries(originalMetadata)) assert.deepEqual(repository.working.assets[hash], value);
});
