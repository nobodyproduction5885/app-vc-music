import { createId, deepClone, normalizeProject } from './model.js';
import { hasOwn, isSafeBranchName, isSafeIdentifier } from './repositoryIntegrity.js';

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])]),
    );
  }
  return value;
}

export function stableStringify(value) {
  return JSON.stringify(canonicalize(value));
}

export function sameValue(a, b) {
  return stableStringify(a) === stableStringify(b);
}

export function headCommit(repository) {
  if (!isSafeBranchName(repository.head) || !hasOwn(repository.branches, repository.head)) return null;
  const id = repository.branches[repository.head];
  return id && isSafeIdentifier(id) && hasOwn(repository.commits, id) ? repository.commits[id] : null;
}

export function isDirty(repository) {
  const head = headCommit(repository);
  if (!head) return true;
  return !sameValue(repository.working, head.snapshot);
}

export function createCommit(repository, message, options = {}) {
  const cleanedMessage = String(message || '').trim();
  if (!cleanedMessage) throw new Error('Commit message is required.');

  if (!isSafeBranchName(repository.head) || !hasOwn(repository.branches, repository.head)) {
    throw new Error('The active branch does not exist or is unsafe.');
  }
  const parent = repository.branches[repository.head];
  const secondParent = options.secondParent ?? null;
  const parents = [parent, secondParent].filter(Boolean);
  for (const parentId of parents) {
    if (!isSafeIdentifier(parentId) || !hasOwn(repository.commits, parentId)) {
      throw new Error('Commit parent does not exist or is unsafe.');
    }
  }
  const id = createId('commit');
  if (!isSafeIdentifier(id) || hasOwn(repository.commits, id)) throw new Error('Could not generate a safe commit ID.');
  const createdAt = new Date().toISOString();
  const snapshot = normalizeProject(deepClone(repository.working));

  const commit = {
    id,
    message: cleanedMessage,
    createdAt,
    parents,
    branch: repository.head,
    snapshot,
  };

  repository.commits[id] = commit;
  repository.branches[repository.head] = id;
  repository.working = deepClone(snapshot);
  repository.updatedAt = createdAt;
  return commit;
}

export function createBranch(repository, branchName, fromCommitId) {
  const name = String(branchName || '').trim();
  if (!isSafeBranchName(name)) {
    throw new Error('Branch names may contain letters, numbers, dot, underscore, slash, and hyphen.');
  }
  if (hasOwn(repository.branches, name)) throw new Error(`Branch "${name}" already exists.`);
  if (fromCommitId === undefined) {
    if (!isSafeBranchName(repository.head) || !hasOwn(repository.branches, repository.head)) {
      throw new Error('The active branch does not exist or is unsafe.');
    }
    fromCommitId = repository.branches[repository.head];
  }
  if (fromCommitId !== null && (!isSafeIdentifier(fromCommitId) || !hasOwn(repository.commits, fromCommitId))) {
    throw new Error('Starting commit does not exist or is unsafe.');
  }
  repository.branches[name] = fromCommitId;
  repository.updatedAt = new Date().toISOString();
  return name;
}

export function checkoutBranch(repository, branchName) {
  if (!isSafeBranchName(branchName) || !hasOwn(repository.branches, branchName)) {
    throw new Error(`Branch "${branchName}" does not exist or is unsafe.`);
  }
  const tip = repository.branches[branchName];
  if (tip && (!isSafeIdentifier(tip) || !hasOwn(repository.commits, tip))) {
    throw new Error('Branch tip does not exist or is unsafe.');
  }
  repository.head = branchName;
  if (tip) repository.working = normalizeProject(deepClone(repository.commits[tip].snapshot));
  repository.updatedAt = new Date().toISOString();
}

export function restoreCommitToWorking(repository, commitId) {
  if (!isSafeIdentifier(commitId) || !hasOwn(repository.commits, commitId)) {
    throw new Error('Commit does not exist or is unsafe.');
  }
  const commit = repository.commits[commitId];
  repository.working = normalizeProject(deepClone(commit.snapshot));
  repository.updatedAt = new Date().toISOString();
}

export function commitsReachableFrom(repository, startId) {
  const seen = new Set();
  const queue = startId ? [startId] : [];
  while (queue.length) {
    const id = queue.shift();
    if (!id || seen.has(id)) continue;
    if (!isSafeIdentifier(id) || !hasOwn(repository.commits, id)) continue;
    seen.add(id);
    queue.push(...repository.commits[id].parents);
  }
  return seen;
}

export function findMergeBase(repository, aId, bId) {
  if (!aId || !bId) return null;
  const aAncestors = commitsReachableFrom(repository, aId);
  const queue = [bId];
  const seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (!id || seen.has(id)) continue;
    if (!isSafeIdentifier(id) || !hasOwn(repository.commits, id)) continue;
    if (aAncestors.has(id)) return id;
    seen.add(id);
    queue.push(...repository.commits[id].parents);
  }
  return null;
}

function mergeAtom(base, current, incoming, path, conflicts) {
  if (sameValue(current, incoming)) return deepClone(current);
  if (sameValue(current, base)) return deepClone(incoming);
  if (sameValue(incoming, base)) return deepClone(current);
  conflicts.push({ path, base: deepClone(base), current: deepClone(current), incoming: deepClone(incoming) });
  return deepClone(current);
}

function mapById(items = []) {
  return new Map(items.map((item) => [item.id, item]));
}

export function previewMerge(repository, incomingBranch) {
  if (incomingBranch === repository.head) throw new Error('Choose a different branch to merge.');
  if (!isSafeBranchName(incomingBranch) || !hasOwn(repository.branches, incomingBranch)) {
    throw new Error('Incoming branch does not exist or is unsafe.');
  }
  if (!isSafeBranchName(repository.head) || !hasOwn(repository.branches, repository.head)) {
    throw new Error('The active branch does not exist or is unsafe.');
  }
  if (isDirty(repository)) throw new Error('Save or discard working changes before previewing a merge.');

  const currentTip = repository.branches[repository.head];
  const incomingTip = repository.branches[incomingBranch];
  if (!incomingTip) throw new Error('Incoming branch has no commits.');
  if (currentTip === incomingTip) throw new Error('These branches already point to the same version.');
  for (const tip of [currentTip, incomingTip].filter(Boolean)) {
    if (!isSafeIdentifier(tip) || !hasOwn(repository.commits, tip)) {
      throw new Error('A merge branch points to a missing or unsafe version.');
    }
  }

  const baseId = findMergeBase(repository, currentTip, incomingTip);
  const base = baseId ? repository.commits[baseId].snapshot : { ...repository.working, tracks: [], assets: {} };
  const current = currentTip ? repository.commits[currentTip].snapshot : repository.working;
  const incoming = repository.commits[incomingTip].snapshot;
  const conflicts = [];

  const merged = deepClone(current);
  merged.name = mergeAtom(base.name, current.name, incoming.name, 'field:name', conflicts);
  merged.bpm = mergeAtom(base.bpm, current.bpm, incoming.bpm, 'field:bpm', conflicts);
  merged.timeSignature = mergeAtom(
    base.timeSignature,
    current.timeSignature,
    incoming.timeSignature,
    'field:timeSignature',
    conflicts,
  );
  merged.assets = { ...(base.assets || {}), ...(current.assets || {}), ...(incoming.assets || {}) };

  const baseTracks = mapById(base.tracks);
  const currentTracks = mapById(current.tracks);
  const incomingTracks = mapById(incoming.tracks);
  const allIds = new Set([...baseTracks.keys(), ...currentTracks.keys(), ...incomingTracks.keys()]);
  const resultTracks = [];

  for (const id of allIds) {
    const b = baseTracks.get(id) ?? null;
    const c = currentTracks.get(id) ?? null;
    const i = incomingTracks.get(id) ?? null;
    const value = mergeAtom(b, c, i, `track:${id}`, conflicts);
    if (value) resultTracks.push(value);
  }

  const order = [...current.tracks.map((t) => t.id), ...incoming.tracks.map((t) => t.id)];
  const rank = new Map(order.map((id, index) => [id, index]));
  resultTracks.sort((a, b) => (rank.get(a.id) ?? 9999) - (rank.get(b.id) ?? 9999));
  merged.tracks = resultTracks;

  return {
    repositoryId: repository.id,
    repositoryRevision: repository.revision,
    currentBranch: repository.head,
    incomingBranch,
    currentTip,
    incomingTip,
    baseId,
    merged,
    conflicts,
  };
}

export function applyMergeResolutions(preview, resolutions = {}) {
  const merged = deepClone(preview.merged);
  for (const conflict of preview.conflicts) {
    const choice = resolutions[conflict.path] || 'current';
    const value = deepClone(choice === 'incoming' ? conflict.incoming : conflict.current);
    if (conflict.path.startsWith('field:')) {
      merged[conflict.path.slice(6)] = value;
    } else if (conflict.path.startsWith('track:')) {
      const id = conflict.path.slice(6);
      merged.tracks = merged.tracks.filter((track) => track.id !== id);
      if (value) merged.tracks.push(value);
    }
  }
  return normalizeProject(merged);
}

export function commitMerge(repository, preview, resolutions = {}, message) {
  if (repository.id !== preview.repositoryId) {
    throw new Error('The open repository changed after the merge preview. Preview again.');
  }
  if (!Number.isSafeInteger(preview.repositoryRevision) || preview.repositoryRevision < 0
      || !Number.isSafeInteger(repository.revision) || repository.revision !== preview.repositoryRevision) {
    throw new Error('The repository revision changed after the merge preview. Preview again.');
  }
  if (repository.head !== preview.currentBranch) throw new Error('The active branch changed after the merge preview. Preview again.');
  if (!hasOwn(repository.branches, preview.currentBranch) || !hasOwn(repository.branches, preview.incomingBranch)) {
    throw new Error('A merge branch no longer exists. Preview again.');
  }
  if (repository.branches[preview.currentBranch] !== preview.currentTip) {
    throw new Error('The current variation advanced after the merge preview. Preview again.');
  }
  if (repository.branches[preview.incomingBranch] !== preview.incomingTip) {
    throw new Error('The incoming variation advanced after the merge preview. Preview again.');
  }
  if (preview.currentTip === preview.incomingTip) throw new Error('A merge version requires two distinct parents.');
  repository.working = applyMergeResolutions(preview, resolutions);
  return createCommit(repository, message || `Merge ${preview.incomingBranch} into ${preview.currentBranch}`, {
    secondParent: preview.incomingTip,
  });
}

export function diffProjects(before, after) {
  const changes = [];
  if (!before) {
    changes.push({ type: 'project', label: 'Initial project snapshot' });
    return changes;
  }
  if (before.name !== after.name) changes.push({ type: 'project', label: `Project renamed: ${before.name} → ${after.name}` });
  if (before.bpm !== after.bpm) changes.push({ type: 'project', label: `Tempo: ${before.bpm} → ${after.bpm} BPM` });
  if (!sameValue(before.timeSignature, after.timeSignature)) {
    changes.push({ type: 'project', label: 'Time signature changed' });
  }

  const beforeTracks = mapById(before.tracks);
  const afterTracks = mapById(after.tracks);
  const ids = new Set([...beforeTracks.keys(), ...afterTracks.keys()]);

  for (const id of ids) {
    const a = beforeTracks.get(id);
    const b = afterTracks.get(id);
    if (!a && b) {
      changes.push({ type: 'track', label: `Added track: ${b.name}` });
      continue;
    }
    if (a && !b) {
      changes.push({ type: 'track', label: `Removed track: ${a.name}` });
      continue;
    }
    if (a.name !== b.name) changes.push({ type: 'track', label: `Track renamed: ${a.name} → ${b.name}` });
    if (a.gain !== b.gain) changes.push({ type: 'mix', label: `${b.name} gain: ${a.gain.toFixed(2)} → ${b.gain.toFixed(2)}` });
    if (a.pan !== b.pan) changes.push({ type: 'mix', label: `${b.name} pan: ${a.pan.toFixed(2)} → ${b.pan.toFixed(2)}` });
    if (a.mute !== b.mute) changes.push({ type: 'mix', label: `${b.name} ${b.mute ? 'muted' : 'unmuted'}` });
    if (a.solo !== b.solo) changes.push({ type: 'mix', label: `${b.name} ${b.solo ? 'soloed' : 'unsoloed'}` });

    const aClips = mapById(a.clips);
    const bClips = mapById(b.clips);
    const clipIds = new Set([...aClips.keys(), ...bClips.keys()]);
    for (const clipId of clipIds) {
      const ac = aClips.get(clipId);
      const bc = bClips.get(clipId);
      if (!ac && bc) changes.push({ type: 'clip', label: `${b.name}: added clip “${bc.name}”` });
      else if (ac && !bc) changes.push({ type: 'clip', label: `${b.name}: removed clip “${ac.name}”` });
      else if (!sameValue(ac, bc)) {
        if (ac.name !== bc.name) changes.push({ type: 'clip', label: `${b.name}: clip renamed “${ac.name}” → “${bc.name}”` });
        if (ac.assetHash !== bc.assetHash) changes.push({ type: 'source', label: `${b.name}: “${bc.name}” source changed` });
        if (ac.start !== bc.start) changes.push({ type: 'timing', label: `${b.name}: “${bc.name}” start ${ac.start.toFixed(2)}s → ${bc.start.toFixed(2)}s` });
        if (ac.offset !== bc.offset) changes.push({ type: 'timing', label: `${b.name}: “${bc.name}” source offset ${ac.offset.toFixed(2)}s → ${bc.offset.toFixed(2)}s` });
        if (ac.duration !== bc.duration) changes.push({ type: 'timing', label: `${b.name}: “${bc.name}” duration ${ac.duration.toFixed(2)}s → ${bc.duration.toFixed(2)}s` });
        if (ac.gain !== bc.gain) changes.push({ type: 'mix', label: `${b.name}: “${bc.name}” gain ${ac.gain.toFixed(2)} → ${bc.gain.toFixed(2)}` });
        if (ac.fadeIn !== bc.fadeIn) changes.push({ type: 'fade', label: `${b.name}: “${bc.name}” fade-in ${Number(ac.fadeIn || 0).toFixed(2)}s → ${Number(bc.fadeIn || 0).toFixed(2)}s` });
        if (ac.fadeOut !== bc.fadeOut) changes.push({ type: 'fade', label: `${b.name}: “${bc.name}” fade-out ${Number(ac.fadeOut || 0).toFixed(2)}s → ${Number(bc.fadeOut || 0).toFixed(2)}s` });
      }
    }
  }

  return changes.length ? changes : [{ type: 'none', label: 'No changes' }];
}

export function firstParentHistory(repository, branchName = repository.head) {
  const result = [];
  if (!isSafeBranchName(branchName) || !hasOwn(repository.branches, branchName)) return result;
  let id = repository.branches[branchName];
  while (id) {
    if (!isSafeIdentifier(id) || !hasOwn(repository.commits, id)) break;
    const commit = repository.commits[id];
    result.push(commit);
    id = commit.parents[0] ?? null;
  }
  return result;
}
