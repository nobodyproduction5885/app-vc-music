import test from 'node:test';
import assert from 'node:assert/strict';

import { createRepository } from '../src/domain/model.js';
import { createCommit } from '../src/domain/versionControl.js';
import { createReleaseTag } from '../src/domain/versionOperations.js';
import {
  exportPortableRepository,
  importPortableRepository,
  preparePortableImport,
  sha256Blob,
} from '../src/storage/indexedDb.js';

async function portableFixture() {
  const blob = new Blob(['historical audio bytes'], { type: 'audio/wav' });
  const hash = await sha256Blob(blob);
  const repository = createRepository('Portable');
  repository.working.assets[hash] = { hash, name: 'history.wav', duration: 1, size: blob.size, type: blob.type, peaks: [] };
  repository.working.tracks[0].clips.push({
    id: 'historical_clip', assetHash: hash, name: 'History', start: 0, offset: 0, duration: 1, gain: 1, fadeIn: 0, fadeOut: 0,
  });
  createCommit(repository, 'Audio version');
  repository.working.tracks[0].clips = [];
  createCommit(repository, 'Removed from working arrangement');
  return { blob, hash, repository };
}

test('portable export includes historical-only reachable audio', async () => {
  const { blob, hash, repository } = await portableFixture();
  const text = await exportPortableRepository(repository, { getAssetBlob: async (key) => key === hash ? blob : null });
  const payload = JSON.parse(text);
  assert.ok(payload.assetData[hash]);
  assert.deepEqual(payload.missingAssets, []);
});

test('portable export reports missing reachable audio', async () => {
  const { hash, repository } = await portableFixture();
  const payload = JSON.parse(await exportPortableRepository(repository, { getAssetBlob: async () => null }));
  assert.deepEqual(payload.missingAssets, [hash]);
});

test('portable import verifies hashes before exposing replacement state', async () => {
  const { blob, repository } = await portableFixture();
  const text = await exportPortableRepository(repository, { getAssetBlob: async () => blob });
  const payload = JSON.parse(text);
  const hash = Object.keys(payload.assetData)[0];
  const marker = payload.assetData[hash].indexOf(',') + 4;
  payload.assetData[hash] = `${payload.assetData[hash].slice(0, marker)}${payload.assetData[hash][marker] === 'A' ? 'B' : 'A'}${payload.assetData[hash].slice(marker + 1)}`;
  let replaced = false;
  await assert.rejects(
    () => importPortableRepository(JSON.stringify(payload), { replaceRepository: async () => { replaced = true; } }),
    /SHA-256 validation/,
  );
  assert.equal(replaced, false);
});

test('unsafe portable repository identifiers are rejected before replacement', async () => {
  const { blob, repository } = await portableFixture();
  const original = structuredClone(repository);
  const text = await exportPortableRepository(repository, { getAssetBlob: async () => blob });
  const mutations = [
    (payload) => { payload.repository.head = 'constructor'; },
    (payload) => { payload.repository.branches.main = 'toString'; },
    (payload) => {
      const tip = payload.repository.branches.main;
      payload.repository.commits[tip].parents = ['__proto__'];
    },
  ];

  for (const mutate of mutations) {
    const payload = JSON.parse(text);
    mutate(payload);
    let replaced = false;
    await assert.rejects(
      () => importPortableRepository(JSON.stringify(payload), { replaceRepository: async () => { replaced = true; } }),
      /Repository validation failed/,
    );
    assert.equal(replaced, false);
    assert.deepEqual(repository, original);
  }
});

test('portable import calculates missing sources rather than trusting the manifest', async () => {
  const { repository } = await portableFixture();
  const text = await exportPortableRepository(repository, { getAssetBlob: async () => null });
  const payload = JSON.parse(text);
  payload.missingAssets = [];
  const prepared = await preparePortableImport(JSON.stringify(payload));
  assert.equal(prepared.missingAssets.length, 1);
});

test('portable import normalizes overlapping fades before replacement', async () => {
  const { blob, repository } = await portableFixture();
  const payload = JSON.parse(await exportPortableRepository(repository, { getAssetBlob: async () => blob }));
  const tip = payload.repository.branches.main;
  const historical = payload.repository.commits[tip].parents[0];
  const clip = payload.repository.commits[historical].snapshot.tracks[0].clips[0];
  clip.duration = 0.5;
  clip.fadeIn = 1;
  clip.fadeOut = 1;
  let prepared;
  await importPortableRepository(JSON.stringify(payload), { replaceRepository: async (value) => { prepared = value; } });
  const normalized = prepared.repository.commits[historical].snapshot.tracks[0].clips[0];
  assert.equal(normalized.fadeIn + normalized.fadeOut, normalized.duration);
});

test('local release tags survive portable export and import', async () => {
  const { blob, repository } = await portableFixture();
  const taggedCommit = repository.branches.main;
  const release = createReleaseTag(repository, { name: 'Local release', notes: 'Version Lab tag', commitId: taggedCommit });
  const text = await exportPortableRepository(repository, { getAssetBlob: async () => blob });
  const prepared = await preparePortableImport(text);
  assert.equal(prepared.repository.schemaVersion, 3);
  assert.deepEqual(prepared.repository.releases[release.id], release);
  assert.equal(prepared.repository.releases[release.id].commitId, taggedCommit);
});

test('invalid portable release targets are rejected before replacement', async () => {
  const { blob, repository } = await portableFixture();
  const release = createReleaseTag(repository, { name: 'Broken target', commitId: repository.branches.main });
  const payload = JSON.parse(await exportPortableRepository(repository, { getAssetBlob: async () => blob }));
  payload.repository.releases[release.id].commitId = 'missing';
  let replaced = false;
  await assert.rejects(
    () => importPortableRepository(JSON.stringify(payload), { replaceRepository: async () => { replaced = true; } }),
    /release .* points to missing/,
  );
  assert.equal(replaced, false);
});

test('valid portable import applies one prepared replacement', async () => {
  const { blob, repository } = await portableFixture();
  const text = await exportPortableRepository(repository, { getAssetBlob: async () => blob });
  let prepared;
  const result = await importPortableRepository(text, { replaceRepository: async (value) => { prepared = value; } });
  assert.equal(result.missingAssets.length, 0);
  assert.equal(prepared.assetBlobs.size, 1);
  assert.equal(prepared.repository.working.name, 'Portable');
  assert.equal(prepared.repository.schemaVersion, 3);
  assert.deepEqual(prepared.repository.releases, {});
});
