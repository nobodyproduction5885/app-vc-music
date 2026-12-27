import { SCHEMA_VERSION, deepClone, normalizeProject } from './model.js';

const MAX_BRANCHES = 1_000;
const MAX_COMMITS = 100_000;
const MAX_RELEASES = 10_000;
const MAX_TRACKS = 10_000;
const MAX_CLIPS_PER_TRACK = 100_000;
const UNSAFE_IDENTIFIERS = new Set(['__proto__', 'prototype', 'constructor']);
const COMMIT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/;
const BRANCH_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,63}$/;

export function hasOwn(map, key) {
  return Boolean(map) && Object.hasOwn(map, key);
}

export function isSafeIdentifier(value) {
  return typeof value === 'string'
    && COMMIT_ID_PATTERN.test(value)
    && !UNSAFE_IDENTIFIERS.has(value.toLowerCase());
}

export function isSafeBranchName(value) {
  return typeof value === 'string'
    && BRANCH_NAME_PATTERN.test(value)
    && !UNSAFE_IDENTIFIERS.has(value.toLowerCase());
}

function fail(message) {
  throw new Error(`Repository validation failed: ${message}`);
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object.`);
  return value;
}

function string(value, label) {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} must be a non-empty string.`);
  return value;
}

function validateTimestamp(value, label) {
  string(value, label);
  if (!Number.isFinite(Date.parse(value))) fail(`${label} must be an ISO-compatible timestamp.`);
}

function validateProject(project, label) {
  object(project, label);
  string(project.id, `${label}.id`);
  string(project.name, `${label}.name`);
  if (!Array.isArray(project.tracks)) fail(`${label}.tracks must be an array.`);
  if (project.tracks.length > MAX_TRACKS) fail(`${label} has too many tracks.`);
  object(project.assets || {}, `${label}.assets`);
  const trackIds = new Set();
  const clipIds = new Set();
  for (const [trackIndex, track] of project.tracks.entries()) {
    object(track, `${label}.tracks[${trackIndex}]`);
    string(track.id, `${label}.tracks[${trackIndex}].id`);
    if (trackIds.has(track.id)) fail(`${label} contains duplicate track ID ${track.id}.`);
    trackIds.add(track.id);
    if (!Array.isArray(track.clips)) fail(`${label}.tracks[${trackIndex}].clips must be an array.`);
    if (track.clips.length > MAX_CLIPS_PER_TRACK) fail(`${label} has too many clips on one track.`);
    for (const [clipIndex, clip] of track.clips.entries()) {
      object(clip, `${label}.tracks[${trackIndex}].clips[${clipIndex}]`);
      string(clip.id, `${label} clip ID`);
      string(clip.assetHash, `${label} clip assetHash`);
      if (!/^[a-f0-9]{64}$/i.test(clip.assetHash)) fail(`${label} clip has an invalid SHA-256 asset hash.`);
      if (clipIds.has(clip.id)) fail(`${label} contains duplicate clip ID ${clip.id}.`);
      clipIds.add(clip.id);
      for (const field of ['start', 'offset', 'duration', 'gain', 'fadeIn', 'fadeOut']) {
        if (!Number.isFinite(Number(clip[field]))) fail(`${label} clip ${clip.id} has invalid ${field}.`);
      }
      if (!project.assets[clip.assetHash]) fail(`${label} clip ${clip.id} references missing asset metadata.`);
    }
  }
}

export function migrateRepository(input) {
  const repository = deepClone(input);
  object(repository, 'repository');
  const version = Number(repository.schemaVersion || 1);
  if (!Number.isInteger(version) || version < 1 || version > SCHEMA_VERSION) {
    fail(`unsupported schema version ${repository.schemaVersion}.`);
  }
  const revision = Number(repository.revision ?? 0);
  repository.revision = Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
  repository.working = normalizeProject(repository.working);
  for (const commit of Object.values(repository.commits || {})) commit.snapshot = normalizeProject(commit.snapshot);
  if (version < 3) repository.releases = {};
  repository.releases ||= {};
  repository.schemaVersion = SCHEMA_VERSION;
  return repository;
}

export function validateRepository(input) {
  const repository = object(input, 'repository');
  if (repository.schemaVersion !== SCHEMA_VERSION) fail(`expected schema version ${SCHEMA_VERSION}.`);
  if (!Number.isSafeInteger(repository.revision) || repository.revision < 0) fail('repository.revision must be a non-negative safe integer.');
  string(repository.id, 'repository.id');
  validateTimestamp(repository.createdAt, 'repository.createdAt');
  validateTimestamp(repository.updatedAt, 'repository.updatedAt');
  string(repository.head, 'repository.head');
  const branches = object(repository.branches, 'repository.branches');
  const commits = object(repository.commits, 'repository.commits');
  const releases = object(repository.releases || {}, 'repository.releases');
  const branchEntries = Object.entries(branches);
  const commitEntries = Object.entries(commits);
  const releaseEntries = Object.entries(releases);
  if (!branchEntries.length) fail('at least one branch is required.');
  if (branchEntries.length > MAX_BRANCHES) fail('too many branches.');
  if (commitEntries.length > MAX_COMMITS) fail('too many commits.');
  if (releaseEntries.length > MAX_RELEASES) fail('too many releases.');
  if (!isSafeBranchName(repository.head)) fail(`invalid HEAD branch name ${repository.head}.`);
  if (!hasOwn(branches, repository.head)) fail('HEAD does not name an existing branch.');
  for (const [branch, tip] of branchEntries) {
    if (!isSafeBranchName(branch)) fail(`invalid branch name ${branch}.`);
    if (tip !== null && !isSafeIdentifier(tip)) fail(`branch ${branch} has invalid commit ID ${tip}.`);
    if (tip !== null && !hasOwn(commits, tip)) fail(`branch ${branch} points to missing commit ${tip}.`);
  }
  for (const [id, commit] of commitEntries) {
    if (!isSafeIdentifier(id)) fail(`invalid commit ID ${id}.`);
    object(commit, `commit ${id}`);
    if (commit.id !== id) fail(`commit map key ${id} does not match commit.id.`);
    if (!isSafeIdentifier(commit.id)) fail(`commit ${id}.id is invalid.`);
    string(commit.message, `commit ${id}.message`);
    validateTimestamp(commit.createdAt, `commit ${id}.createdAt`);
    if (!isSafeBranchName(commit.branch)) fail(`commit ${id}.branch is invalid.`);
    if (!Array.isArray(commit.parents) || commit.parents.length > 2) fail(`commit ${id} has invalid parents.`);
    if (new Set(commit.parents).size !== commit.parents.length) fail(`commit ${id} repeats a parent.`);
    for (const parent of commit.parents) {
      if (!isSafeIdentifier(parent)) fail(`commit ${id} has invalid parent ID ${parent}.`);
      if (!hasOwn(commits, parent)) fail(`commit ${id} points to missing parent ${parent}.`);
    }
    validateProject(commit.snapshot, `commit ${id}.snapshot`);
  }
  const releaseNames = new Set();
  for (const [id, release] of releaseEntries) {
    if (!isSafeIdentifier(id)) fail(`invalid release ID ${id}.`);
    object(release, `release ${id}`);
    if (release.id !== id) fail(`release map key ${id} does not match release.id.`);
    if (!isSafeIdentifier(release.id)) fail(`release ${id}.id is invalid.`);
    const name = string(release.name, `release ${id}.name`);
    if (name.length > 120) fail(`release ${id}.name is too long.`);
    const normalizedName = name.trim().toLocaleLowerCase('en-US');
    if (releaseNames.has(normalizedName)) fail(`release name ${name} is duplicated.`);
    releaseNames.add(normalizedName);
    if (typeof release.notes !== 'string' || release.notes.length > 2_000) fail(`release ${id}.notes is invalid.`);
    if (!isSafeIdentifier(release.commitId) || !hasOwn(commits, release.commitId)) {
      fail(`release ${id} points to missing or unsafe commit ${release.commitId}.`);
    }
    validateTimestamp(release.createdAt, `release ${id}.createdAt`);
  }
  const visiting = new Set();
  const visited = new Set();
  const visit = (id) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) fail(`commit graph contains a cycle at ${id}.`);
    if (!isSafeIdentifier(id) || !hasOwn(commits, id)) fail(`commit traversal reached invalid commit ${id}.`);
    visiting.add(id);
    for (const parent of commits[id].parents) visit(parent);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of Object.keys(commits)) visit(id);
  validateProject(repository.working, 'repository.working');
  return repository;
}

export function referencedAssetHashes(repository) {
  const hashes = new Set();
  const collect = (project) => {
    for (const track of project?.tracks || []) {
      for (const clip of track.clips || []) if (clip.assetHash) hashes.add(clip.assetHash);
    }
  };
  collect(repository.working);
  for (const commit of Object.values(repository.commits || {})) collect(commit.snapshot);
  return hashes;
}
