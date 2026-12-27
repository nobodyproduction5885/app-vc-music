import {
  MIN_CLIP_DURATION,
  clamp,
  createId,
  deepClone,
  normalizeFadePair,
  normalizeProject,
} from './model.js';

export function snapStepSeconds(bpm, subdivision = 1) {
  const safeBpm = clamp(Number(bpm) || 120, 30, 300);
  const safeSubdivision = clamp(Math.round(Number(subdivision) || 1), 1, 32);
  return 60 / safeBpm / safeSubdivision;
}

export function snapTime(seconds, bpm, subdivision = 1, enabled = true) {
  const safe = Math.max(0, Number(seconds) || 0);
  if (!enabled) return safe;
  const step = snapStepSeconds(bpm, subdivision);
  return Math.max(0, Math.round(safe / step) * step);
}

export function findClip(project, clipId) {
  for (const track of project.tracks || []) {
    const index = (track.clips || []).findIndex((clip) => clip.id === clipId);
    if (index >= 0) return { track, clip: track.clips[index], index };
  }
  return null;
}

function sourceDuration(project, clip) {
  return Number(project.assets?.[clip.assetHash]?.duration) || Number(clip.offset) + Number(clip.duration);
}

export function getClipTrimBounds(project, clipOrId) {
  const clip = typeof clipOrId === 'string' ? findClip(project, clipOrId)?.clip : clipOrId;
  if (!clip) throw new Error('Clip does not exist.');
  const start = Number(clip.start);
  const offset = Number(clip.offset);
  const duration = Number(clip.duration);
  return Object.freeze({
    startMinimum: Math.max(0, start - offset),
    startMaximum: start + duration - MIN_CLIP_DURATION,
    endMinimum: start + MIN_CLIP_DURATION,
    endMaximum: start + Math.max(MIN_CLIP_DURATION, sourceDuration(project, clip) - offset),
  });
}

function normalizeFades(clip) {
  const fades = normalizeFadePair(clip.duration, clip.fadeIn, clip.fadeOut);
  clip.fadeIn = fades.fadeIn;
  clip.fadeOut = fades.fadeOut;
  return clip;
}

export function moveClip(project, clipId, targetTrackId, start, snap = {}) {
  const found = findClip(project, clipId);
  const target = project.tracks.find((track) => track.id === targetTrackId);
  if (!found) throw new Error('Clip does not exist.');
  if (!target) throw new Error('Target track does not exist.');
  found.track.clips.splice(found.index, 1);
  found.clip.start = snapTime(start, project.bpm, snap.subdivision, snap.enabled);
  target.clips.push(found.clip);
  target.clips.sort((a, b) => a.start - b.start);
  return found.clip;
}

export function trimClipStart(project, clipId, requestedStart, snap = {}) {
  const found = findClip(project, clipId);
  if (!found) throw new Error('Clip does not exist.');
  const { clip } = found;
  const originalEnd = clip.start + clip.duration;
  const bounds = getClipTrimBounds(project, clip);
  const nextStart = clamp(
    snapTime(requestedStart, project.bpm, snap.subdivision, snap.enabled),
    bounds.startMinimum,
    bounds.startMaximum,
  );
  const delta = nextStart - clip.start;
  clip.start = nextStart;
  clip.offset = clamp(clip.offset + delta, 0, Math.max(0, sourceDuration(project, clip) - MIN_CLIP_DURATION));
  clip.duration = Math.min(
    Math.max(MIN_CLIP_DURATION, originalEnd - nextStart),
    Math.max(MIN_CLIP_DURATION, sourceDuration(project, clip) - clip.offset),
  );
  return normalizeFades(clip);
}

export function trimClipEnd(project, clipId, requestedEnd, snap = {}) {
  const found = findClip(project, clipId);
  if (!found) throw new Error('Clip does not exist.');
  const { clip } = found;
  const bounds = getClipTrimBounds(project, clip);
  const nextEnd = clamp(
    snapTime(requestedEnd, project.bpm, snap.subdivision, snap.enabled),
    bounds.endMinimum,
    bounds.endMaximum,
  );
  clip.duration = Math.max(MIN_CLIP_DURATION, nextEnd - clip.start);
  return normalizeFades(clip);
}

export function splitClip(project, clipId, playhead) {
  const found = findClip(project, clipId);
  if (!found) throw new Error('Clip does not exist.');
  const { track, clip, index } = found;
  const splitAt = Number(playhead);
  const relative = splitAt - clip.start;
  if (!Number.isFinite(splitAt) || relative < MIN_CLIP_DURATION || relative > clip.duration - MIN_CLIP_DURATION) {
    throw new Error('Place the playhead inside the clip before splitting.');
  }
  const originalEnd = clip.start + clip.duration;
  const right = {
    ...deepClone(clip),
    id: createId('clip'),
    name: `${clip.name} (split)`,
    start: splitAt,
    offset: clip.offset + relative,
    duration: originalEnd - splitAt,
    fadeIn: 0,
  };
  clip.duration = relative;
  clip.fadeOut = 0;
  normalizeFades(clip);
  normalizeFades(right);
  track.clips.splice(index + 1, 0, right);
  return { left: clip, right };
}

export function setClipFades(project, clipId, fadeIn, fadeOut) {
  const found = findClip(project, clipId);
  if (!found) throw new Error('Clip does not exist.');
  found.clip.fadeIn = Number(fadeIn) || 0;
  found.clip.fadeOut = Number(fadeOut) || 0;
  return normalizeFades(found.clip);
}

export function reorderTrack(project, trackId, direction) {
  const index = project.tracks.findIndex((track) => track.id === trackId);
  if (index < 0) throw new Error('Track does not exist.');
  const target = clamp(index + Math.sign(Number(direction) || 0), 0, project.tracks.length - 1);
  if (target === index) return false;
  const [track] = project.tracks.splice(index, 1);
  project.tracks.splice(target, 0, track);
  return true;
}

export function deleteTrack(project, trackId) {
  if (project.tracks.length <= 1) throw new Error('A project must keep at least one track.');
  const index = project.tracks.findIndex((track) => track.id === trackId);
  if (index < 0) throw new Error('Track does not exist.');
  return project.tracks.splice(index, 1)[0];
}

export function naturalStemSort(files) {
  return [...files].sort((a, b) =>
    String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: 'base' }),
  );
}

export function cleanStemName(fileName) {
  return String(fileName || 'Stem')
    .replace(/\.[^.]+$/, '')
    .replace(/^\s*\d+[\s._-]*/, '')
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Stem';
}

export function createWorkingHistory(project, limit = 100) {
  return {
    past: [],
    present: deepClone(normalizeProject(project)),
    future: [],
    limit: Math.max(1, Number(limit) || 100),
  };
}

export function recordWorkingSnapshot(history, project) {
  history.past.push(deepClone(history.present));
  if (history.past.length > history.limit) history.past.shift();
  history.present = deepClone(normalizeProject(project));
  history.future = [];
  return deepClone(history.present);
}

export function undoWorkingSnapshot(history) {
  if (!history.past.length) return null;
  history.future.unshift(deepClone(history.present));
  history.present = history.past.pop();
  return deepClone(history.present);
}

export function redoWorkingSnapshot(history) {
  if (!history.future.length) return null;
  history.past.push(deepClone(history.present));
  history.present = history.future.shift();
  return deepClone(history.present);
}
