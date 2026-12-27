import { createId, deepClone, normalizeProject } from './model.js';
import { hasOwn, isSafeBranchName, isSafeIdentifier } from './repositoryIntegrity.js';
import {
  createCommit,
  diffProjects,
  findMergeBase,
  isDirty,
  sameValue,
  stableStringify,
} from './versionControl.js';

const TRACK_FIELDS = ['name', 'gain', 'pan', 'mute', 'solo'];
const CLIP_FIELDS = ['name', 'assetHash', 'start', 'offset', 'duration', 'gain', 'fadeIn', 'fadeOut'];

function mapById(items = []) {
  return new Map(items.map((item) => [item.id, item]));
}

function itemIds(items = []) {
  return items.map((item) => item.id);
}

function insertOrderedId(order, id, reference) {
  const referenceIndex = reference.indexOf(id);
  for (let index = referenceIndex - 1; index >= 0; index -= 1) {
    const previousIndex = order.indexOf(reference[index]);
    if (previousIndex >= 0) {
      order.splice(previousIndex + 1, 0, id);
      return;
    }
  }
  for (let index = referenceIndex + 1; index < reference.length; index += 1) {
    const nextIndex = order.indexOf(reference[index]);
    if (nextIndex >= 0) {
      order.splice(nextIndex, 0, id);
      return;
    }
  }
  order.push(id);
}

function orderedIds(preferred, fallbacks, availableIds) {
  const order = [];
  for (const reference of [preferred, ...fallbacks]) {
    for (const id of reference || []) {
      if (!availableIds.has(id) || order.includes(id)) continue;
      insertOrderedId(order, id, reference);
    }
  }
  for (const id of availableIds) if (!order.includes(id)) order.push(id);
  return order;
}

function entityOrderTarget(kind, idKey, id, baseItems, currentItems, incomingItems, extra = {}) {
  return {
    kind,
    [idKey]: id,
    baseOrder: itemIds(baseItems),
    currentOrder: itemIds(currentItems),
    incomingOrder: itemIds(incomingItems),
    ...extra,
  };
}

function mergeScalar(base, current, incoming, path, label, conflicts, target) {
  if (sameValue(current, incoming)) return deepClone(current);
  if (sameValue(current, base)) return deepClone(incoming);
  if (sameValue(incoming, base)) return deepClone(current);
  conflicts.push({ path, label, base: deepClone(base), current: deepClone(current), incoming: deepClone(incoming), target });
  return deepClone(current);
}

function mergeEntity(base, current, incoming, path, label, conflicts, target, mergeExisting) {
  if (sameValue(current, incoming)) return deepClone(current);
  if (sameValue(current, base)) return deepClone(incoming);
  if (sameValue(incoming, base)) return deepClone(current);
  if (base && current && incoming) return mergeExisting(base, current, incoming);
  conflicts.push({ path, label, base: deepClone(base), current: deepClone(current), incoming: deepClone(incoming), target });
  return deepClone(current);
}

function mergeTrack(base, current, incoming, conflicts) {
  const merged = deepClone(current);
  for (const field of TRACK_FIELDS) {
    merged[field] = mergeScalar(
      base[field],
      current[field],
      incoming[field],
      `track:${current.id}:field:${field}`,
      `${current.name || incoming.name}: ${field}`,
      conflicts,
      { kind: 'track-field', trackId: current.id, field },
    );
  }
  const baseClips = mapById(base.clips);
  const currentClips = mapById(current.clips);
  const incomingClips = mapById(incoming.clips);
  const clipIds = new Set([...baseClips.keys(), ...currentClips.keys(), ...incomingClips.keys()]);
  const clips = [];
  for (const clipId of clipIds) {
    const b = baseClips.get(clipId) ?? null;
    const c = currentClips.get(clipId) ?? null;
    const i = incomingClips.get(clipId) ?? null;
    const clip = mergeEntity(
      b,
      c,
      i,
      `track:${current.id}:clip:${clipId}`,
      `${merged.name}: clip ${c?.name || i?.name || b?.name || clipId}`,
      conflicts,
      entityOrderTarget('clip', 'clipId', clipId, base.clips, current.clips, incoming.clips, { trackId: current.id }),
      (baseClip, currentClip, incomingClip) => {
        const result = deepClone(currentClip);
        for (const field of CLIP_FIELDS) {
          result[field] = mergeScalar(
            baseClip[field],
            currentClip[field],
            incomingClip[field],
            `track:${current.id}:clip:${clipId}:field:${field}`,
            `${merged.name}: ${currentClip.name || incomingClip.name} ${field}`,
            conflicts,
            { kind: 'clip-field', trackId: current.id, clipId, field },
          );
        }
        return result;
      },
    );
    if (clip) clips.push(clip);
  }
  const clipMap = mapById(clips);
  const clipOrder = orderedIds(
    itemIds(current.clips),
    [itemIds(incoming.clips), itemIds(base.clips)],
    new Set(clipMap.keys()),
  );
  merged.clips = clipOrder.map((id) => clipMap.get(id)).filter(Boolean);
  return merged;
}

function mergeTrackOrder(base, current, incoming, availableIds, conflicts) {
  const baseOrder = itemIds(base.tracks || []);
  const currentOrder = itemIds(current.tracks || []);
  const incomingOrder = itemIds(incoming.tracks || []);
  const currentIds = new Set(currentOrder);
  const incomingIds = new Set(incomingOrder);
  // Compare only tracks that exist in all three versions. A deletion changes
  // membership, not the relative order of the tracks that remain.
  const sharedIds = new Set(baseOrder.filter((id) => currentIds.has(id) && incomingIds.has(id)));
  const baseSharedOrder = baseOrder.filter((id) => sharedIds.has(id));
  const currentSharedOrder = currentOrder.filter((id) => sharedIds.has(id));
  const incomingSharedOrder = incomingOrder.filter((id) => sharedIds.has(id));
  let preferred = currentOrder;
  let fallbacks = [incomingOrder, baseOrder];
  if (sameValue(currentSharedOrder, incomingSharedOrder)) {
    // No genuine relative-order change: preserve current placement for any
    // retained entity and merge additions deterministically afterward.
  } else if (sameValue(currentSharedOrder, baseSharedOrder)) {
    preferred = incomingOrder;
    fallbacks = [currentOrder, baseOrder];
  } else if (sameValue(incomingSharedOrder, baseSharedOrder)) {
    // Current has the sole genuine reorder and remains preferred.
  } else {
    conflicts.push({
      path: 'order:tracks',
      label: 'Track order',
      base: baseOrder,
      current: currentOrder,
      incoming: incomingOrder,
      target: { kind: 'track-order' },
    });
  }
  return orderedIds(preferred, fallbacks, availableIds);
}

export function granularMergeProjects(base, current, incoming) {
  const conflicts = [];
  const merged = deepClone(current);
  for (const field of ['name', 'bpm', 'timeSignature']) {
    merged[field] = mergeScalar(
      base?.[field],
      current?.[field],
      incoming?.[field],
      `project:${field}`,
      `Project ${field}`,
      conflicts,
      { kind: 'project-field', field },
    );
  }
  merged.assets = { ...(base?.assets || {}), ...(current?.assets || {}), ...(incoming?.assets || {}) };
  const baseTracks = mapById(base?.tracks || []);
  const currentTracks = mapById(current?.tracks || []);
  const incomingTracks = mapById(incoming?.tracks || []);
  const trackIds = new Set([...baseTracks.keys(), ...currentTracks.keys(), ...incomingTracks.keys()]);
  const tracks = [];
  for (const trackId of trackIds) {
    const b = baseTracks.get(trackId) ?? null;
    const c = currentTracks.get(trackId) ?? null;
    const i = incomingTracks.get(trackId) ?? null;
    const track = mergeEntity(
      b,
      c,
      i,
      `track:${trackId}`,
      `Track ${c?.name || i?.name || b?.name || trackId}`,
      conflicts,
      entityOrderTarget('track', 'trackId', trackId, base?.tracks, current?.tracks, incoming?.tracks),
      (baseTrack, currentTrack, incomingTrack) => mergeTrack(baseTrack, currentTrack, incomingTrack, conflicts),
    );
    if (track) tracks.push(track);
  }
  const trackMap = mapById(tracks);
  const order = mergeTrackOrder(base || { tracks: [] }, current || { tracks: [] }, incoming || { tracks: [] }, new Set(trackMap.keys()), conflicts);
  merged.tracks = order.map((id) => trackMap.get(id)).filter(Boolean);
  return { merged: normalizeProject(merged), conflicts };
}

function findTrack(project, trackId) {
  return project.tracks.find((track) => track.id === trackId) ?? null;
}

function replaceEntityInPlace(items, id, value, target, choice) {
  const existingIndex = items.findIndex((item) => item.id === id);
  if (existingIndex >= 0) {
    if (value) items[existingIndex] = value;
    else items.splice(existingIndex, 1);
    return;
  }
  if (!value) return;
  const preferred = choice === 'incoming' ? target.incomingOrder : target.currentOrder;
  const fallbacks = choice === 'incoming'
    ? [target.baseOrder, target.currentOrder]
    : [target.baseOrder, target.incomingOrder];
  const order = orderedIds(preferred, fallbacks, new Set([...items.map((item) => item.id), id]));
  items.splice(order.indexOf(id), 0, value);
}

function applyConflict(project, conflict, choice) {
  const value = deepClone(choice === 'incoming' ? conflict.incoming : conflict.current);
  const target = conflict.target;
  if (target.kind === 'project-field') project[target.field] = value;
  if (target.kind === 'track-order') {
    const tracks = mapById(project.tracks);
    const preferred = choice === 'incoming' ? conflict.incoming : conflict.current;
    const fallbacks = choice === 'incoming'
      ? [conflict.base, conflict.current]
      : [conflict.base, conflict.incoming];
    const order = orderedIds(preferred, fallbacks, new Set(tracks.keys()));
    project.tracks = order.map((id) => tracks.get(id)).filter(Boolean);
  }
  if (target.kind === 'track') {
    replaceEntityInPlace(project.tracks, target.trackId, value, target, choice);
  }
  if (target.kind === 'track-field') {
    const track = findTrack(project, target.trackId);
    if (track) track[target.field] = value;
  }
  if (target.kind === 'clip') {
    const track = findTrack(project, target.trackId);
    if (!track) return;
    replaceEntityInPlace(track.clips, target.clipId, value, target, choice);
  }
  if (target.kind === 'clip-field') {
    const track = findTrack(project, target.trackId);
    const clip = track?.clips.find((item) => item.id === target.clipId);
    if (clip) clip[target.field] = value;
  }
}

export function applyGranularResolutions(preview, resolutions = {}) {
  const project = deepClone(preview.merged);
  for (const conflict of preview.conflicts) {
    applyConflict(project, conflict, resolutions[conflict.path] || 'current');
  }
  return normalizeProject(project);
}

function ensureCommit(repository, commitId) {
  if (!isSafeIdentifier(commitId) || !hasOwn(repository.commits, commitId)) {
    throw new Error('Selected saved version does not exist or is unsafe.');
  }
  return repository.commits[commitId];
}

function ensureCurrentBranch(repository) {
  if (!isSafeBranchName(repository.head) || !hasOwn(repository.branches, repository.head)) {
    throw new Error('The active variation does not exist or is unsafe.');
  }
}

function ensureClean(repository) {
  ensureCurrentBranch(repository);
  if (isDirty(repository)) throw new Error('Save or discard working changes before this version operation.');
}

function ensurePreviewRepository(repository, preview) {
  if (repository.id !== preview.repositoryId) throw new Error('The open repository changed after preview. Preview again.');
  if (!Number.isSafeInteger(preview.repositoryRevision) || preview.repositoryRevision < 0
      || !Number.isSafeInteger(repository.revision) || repository.revision !== preview.repositoryRevision) {
    throw new Error('The repository revision changed after preview. Preview again.');
  }
}

function ensurePreviewWorkingState(repository) {
  if (isDirty(repository)) throw new Error('Working changes appeared after preview. Save or discard them and preview again.');
}

function ensureSnapshotFingerprint(repository, commitId, fingerprint, label) {
  const commit = ensureCommit(repository, commitId);
  if (stableStringify(commit.snapshot) !== fingerprint) {
    throw new Error(`${label} changed after preview. Preview again.`);
  }
  return commit;
}

function ensureSourceParent(source, preview) {
  if (source.parents[0] !== preview.sourceParentId) {
    throw new Error('The source parent changed after preview. Preview again.');
  }
}

export function previewGranularBranchMerge(repository, incomingBranch) {
  ensureClean(repository);
  if (!isSafeBranchName(incomingBranch) || !hasOwn(repository.branches, incomingBranch) || incomingBranch === repository.head) {
    throw new Error('Choose another existing safe variation to merge.');
  }
  const currentTip = repository.branches[repository.head];
  const incomingTip = repository.branches[incomingBranch];
  if (!currentTip || !incomingTip) throw new Error('Both variations need saved versions before merging.');
  if (currentTip === incomingTip) throw new Error('These variations already point to the same saved version.');
  const currentCommit = ensureCommit(repository, currentTip);
  const incomingCommit = ensureCommit(repository, incomingTip);
  const baseId = findMergeBase(repository, currentTip, incomingTip);
  const base = baseId ? ensureCommit(repository, baseId).snapshot : { ...repository.working, tracks: [], assets: {} };
  const current = currentCommit.snapshot;
  const incoming = incomingCommit.snapshot;
  const result = granularMergeProjects(base, current, incoming);
  return {
    type: 'branch-merge',
    repositoryId: repository.id,
    repositoryRevision: repository.revision,
    currentBranch: repository.head,
    incomingBranch,
    currentTip,
    incomingTip,
    baseId,
    fingerprints: {
      base: stableStringify(base),
      current: stableStringify(current),
      incoming: stableStringify(incoming),
    },
    ...result,
  };
}

export function commitGranularBranchMerge(repository, preview, resolutions = {}, message) {
  if (preview.type !== 'branch-merge') throw new Error('Invalid branch merge preview.');
  ensurePreviewRepository(repository, preview);
  ensureCurrentBranch(repository);
  if (repository.head !== preview.currentBranch) throw new Error('The active variation changed after preview.');
  if (!hasOwn(repository.branches, preview.incomingBranch)) throw new Error('The incoming variation no longer exists.');
  if (repository.branches[preview.currentBranch] !== preview.currentTip || repository.branches[preview.incomingBranch] !== preview.incomingTip) {
    throw new Error('A variation advanced after preview. Preview again.');
  }
  if (findMergeBase(repository, preview.currentTip, preview.incomingTip) !== preview.baseId) {
    throw new Error('Merge ancestry changed after preview. Preview again.');
  }
  ensureSnapshotFingerprint(repository, preview.currentTip, preview.fingerprints.current, 'The current saved version');
  ensureSnapshotFingerprint(repository, preview.incomingTip, preview.fingerprints.incoming, 'The incoming saved version');
  if (preview.baseId) ensureSnapshotFingerprint(repository, preview.baseId, preview.fingerprints.base, 'The merge base');
  ensurePreviewWorkingState(repository);
  repository.working = applyGranularResolutions(preview, resolutions);
  return createCommit(repository, message || `Merge ${preview.incomingBranch} into ${preview.currentBranch}`, {
    secondParent: preview.incomingTip,
  });
}

export function previewVersionTransfer(repository, sourceCommitId, direction = 'apply') {
  if (!['apply', 'revert'].includes(direction)) throw new Error('Version transfer direction must be apply or revert.');
  ensureClean(repository);
  const source = ensureCommit(repository, sourceCommitId);
  const parentId = source.parents[0];
  if (!parentId) throw new Error('The initial saved version cannot be selectively applied or reverted.');
  const parent = ensureCommit(repository, parentId);
  const currentTip = repository.branches[repository.head];
  const current = currentTip ? ensureCommit(repository, currentTip).snapshot : repository.working;
  const base = direction === 'revert' ? source.snapshot : parent.snapshot;
  const incoming = direction === 'revert' ? parent.snapshot : source.snapshot;
  const result = granularMergeProjects(base, current, incoming);
  return {
    type: 'version-transfer',
    repositoryId: repository.id,
    repositoryRevision: repository.revision,
    direction,
    currentBranch: repository.head,
    currentTip,
    sourceCommitId,
    sourceParentId: parentId,
    fingerprints: {
      current: stableStringify(current),
      source: stableStringify(source.snapshot),
      parent: stableStringify(parent.snapshot),
    },
    ...result,
  };
}

export function commitVersionTransfer(repository, preview, resolutions = {}, message) {
  if (preview.type !== 'version-transfer') throw new Error('Invalid version transfer preview.');
  ensurePreviewRepository(repository, preview);
  ensureCurrentBranch(repository);
  if (repository.head !== preview.currentBranch || repository.branches[preview.currentBranch] !== preview.currentTip) {
    throw new Error('The current variation advanced after preview. Preview again.');
  }
  const source = ensureSnapshotFingerprint(repository, preview.sourceCommitId, preview.fingerprints.source, 'The source saved version');
  ensureSourceParent(source, preview);
  ensureSnapshotFingerprint(repository, preview.sourceParentId, preview.fingerprints.parent, 'The source parent');
  const current = preview.currentTip
    ? ensureSnapshotFingerprint(repository, preview.currentTip, preview.fingerprints.current, 'The current saved version').snapshot
    : repository.working;
  ensurePreviewWorkingState(repository);
  const merged = applyGranularResolutions(preview, resolutions);
  if (sameValue(merged, current)) {
    throw new Error('This version operation would not change the current saved version. Choose a different version or resolution.');
  }
  repository.working = merged;
  const verb = preview.direction === 'revert' ? 'Revert' : 'Apply';
  return createCommit(repository, message || `${verb} “${source.message}”`);
}

export function compareSavedVersions(repository, beforeId, afterId) {
  const before = ensureCommit(repository, beforeId);
  const after = ensureCommit(repository, afterId);
  return diffProjects(before.snapshot, after.snapshot);
}

export function createReleaseTag(repository, { name, commitId, notes = '' }) {
  const cleanedName = String(name || '').trim();
  const cleanedNotes = String(notes || '').trim();
  if (!cleanedName || cleanedName.length > 120) throw new Error('Release name must contain 1–120 characters.');
  if (cleanedNotes.length > 2_000) throw new Error('Release notes must contain at most 2000 characters.');
  ensureCommit(repository, commitId);
  repository.releases ||= {};
  const normalizedName = cleanedName.toLocaleLowerCase('en-US');
  if (Object.values(repository.releases).some((release) => release.name.trim().toLocaleLowerCase('en-US') === normalizedName)) {
    throw new Error('A release with that name already exists.');
  }
  const id = createId('release');
  if (!isSafeIdentifier(id) || hasOwn(repository.releases, id)) throw new Error('Could not create a safe release ID.');
  const release = { id, name: cleanedName, notes: cleanedNotes, commitId, createdAt: new Date().toISOString() };
  repository.releases[id] = release;
  repository.updatedAt = release.createdAt;
  return release;
}

export function deleteReleaseTag(repository, releaseId) {
  if (!isSafeIdentifier(releaseId) || !hasOwn(repository.releases || {}, releaseId)) {
    throw new Error('Release tag does not exist or is unsafe.');
  }
  const release = repository.releases[releaseId];
  delete repository.releases[releaseId];
  repository.updatedAt = new Date().toISOString();
  return release;
}

export function buildVersionGraph(repository) {
  const commits = Object.values(repository.commits || {})
    .filter((commit) => isSafeIdentifier(commit.id))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
  const laneByCommit = new Map();
  let nextLane = 0;
  const branches = Object.entries(repository.branches || {})
    .filter(([name]) => isSafeBranchName(name))
    .sort(([a], [b]) => (a === 'main' ? -1 : b === 'main' ? 1 : a.localeCompare(b)));
  for (const [, tip] of branches) {
    if (!tip) continue;
    const lane = nextLane++;
    let id = tip;
    while (id && hasOwn(repository.commits, id) && !laneByCommit.has(id)) {
      laneByCommit.set(id, lane);
      id = repository.commits[id].parents[0] || null;
    }
  }
  for (const commit of commits) if (!laneByCommit.has(commit.id)) laneByCommit.set(commit.id, nextLane++);
  const rowByCommit = new Map(commits.map((commit, index) => [commit.id, index]));
  const branchLabels = new Map();
  for (const [name, tip] of branches) {
    if (!tip) continue;
    const labels = branchLabels.get(tip) || [];
    labels.push(name);
    branchLabels.set(tip, labels);
  }
  const releaseLabels = new Map();
  const releases = Object.values(repository.releases || {})
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  for (const release of releases) {
    const labels = releaseLabels.get(release.commitId) || [];
    labels.push(release.name);
    releaseLabels.set(release.commitId, labels);
  }
  const nodes = commits.map((commit) => ({
    id: commit.id,
    message: commit.message,
    createdAt: commit.createdAt,
    lane: laneByCommit.get(commit.id) || 0,
    row: rowByCommit.get(commit.id) || 0,
    branches: branchLabels.get(commit.id) || [],
    releases: releaseLabels.get(commit.id) || [],
    parents: [...commit.parents],
  }));
  const edges = [];
  for (const node of nodes) {
    for (const [parentIndex, parentId] of node.parents.entries()) {
      if (!rowByCommit.has(parentId)) continue;
      edges.push({
        from: node.id,
        to: parentId,
        parentIndex,
        fromLane: node.lane,
        toLane: laneByCommit.get(parentId) || 0,
        fromRow: node.row,
        toRow: rowByCommit.get(parentId),
      });
    }
  }
  return { nodes, edges, laneCount: Math.max(1, nextLane) };
}
