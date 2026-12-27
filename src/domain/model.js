export const SCHEMA_VERSION = 3;
export const MIN_CLIP_DURATION = 0.01;

// Creation provenance is session-only. Loaded/cloned/portable repositories do
// not acquire it, and it never enters snapshots or a persisted format.
const freshRepositoryProjects = new WeakMap();

export function getFreshRepositoryProject(repository) {
  return deepClone(freshRepositoryProjects.get(repository) ?? null);
}

export function createId(prefix = 'id') {
  const uuid = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${uuid}`;
}

export function deepClone(value) {
  return value == null ? value : structuredClone(value);
}

export function createTrack(name = 'Audio Track') {
  return {
    id: createId('track'),
    name,
    gain: 1,
    pan: 0,
    mute: false,
    solo: false,
    clips: [],
  };
}

export function createProject(name = 'Untitled Song') {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: createId('project'),
    name,
    bpm: 120,
    timeSignature: { numerator: 4, denominator: 4 },
    tracks: [createTrack('Vocals'), createTrack('Music'), createTrack('Drums')],
    assets: {},
  };
}

export function createRepository(name = 'Untitled Song') {
  const working = createProject(name);
  const repository = {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    id: createId('repo'),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    head: 'main',
    branches: { main: null },
    commits: {},
    releases: {},
    working,
  };
  freshRepositoryProjects.set(repository, deepClone(working));
  return repository;
}

export function projectDuration(project) {
  let max = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      max = Math.max(max, Number(clip.start || 0) + Number(clip.duration || 0));
    }
  }
  return max;
}

export function normalizeFadePair(duration, fadeIn, fadeOut) {
  const safeDuration = Math.max(MIN_CLIP_DURATION, Number(duration) || MIN_CLIP_DURATION);
  let safeFadeIn = clamp(Number(fadeIn) || 0, 0, safeDuration);
  let safeFadeOut = clamp(Number(fadeOut) || 0, 0, safeDuration);
  const total = safeFadeIn + safeFadeOut;
  if (total > safeDuration && total > 0) {
    const scale = safeDuration / total;
    safeFadeIn *= scale;
    safeFadeOut *= scale;
  }
  return { fadeIn: safeFadeIn, fadeOut: safeFadeOut };
}

export function normalizeProject(project) {
  return {
    ...project,
    schemaVersion: SCHEMA_VERSION,
    bpm: clamp(Number(project.bpm) || 120, 30, 300),
    timeSignature: {
      numerator: clamp(Math.round(Number(project.timeSignature?.numerator) || 4), 1, 32),
      denominator: [1, 2, 4, 8, 16, 32].includes(Number(project.timeSignature?.denominator))
        ? Number(project.timeSignature.denominator)
        : 4,
    },
    assets: { ...(project.assets || {}) },
    tracks: (project.tracks || []).map((track) => ({
      ...track,
      name: String(track.name || 'Audio Track'),
      gain: clamp(Number(track.gain ?? 1), 0, 2),
      pan: clamp(Number(track.pan ?? 0), -1, 1),
      mute: Boolean(track.mute),
      solo: Boolean(track.solo),
      clips: (track.clips || [])
        .map((clip) => {
          const assetDuration = Number(project.assets?.[clip.assetHash]?.duration);
          const hasSourceDuration = Number.isFinite(assetDuration) && assetDuration > 0;
          const requestedOffset = Math.max(0, Number(clip.offset) || 0);
          const offset = hasSourceDuration
            ? clamp(requestedOffset, 0, Math.max(0, assetDuration - MIN_CLIP_DURATION))
            : requestedOffset;
          const requestedDuration = Math.max(MIN_CLIP_DURATION, Number(clip.duration) || MIN_CLIP_DURATION);
          const duration = hasSourceDuration
            ? clamp(requestedDuration, MIN_CLIP_DURATION, Math.max(MIN_CLIP_DURATION, assetDuration - offset))
            : requestedDuration;
          const fades = normalizeFadePair(duration, clip.fadeIn, clip.fadeOut);
          return {
            ...clip,
            name: String(clip.name || 'Audio clip'),
            start: Math.max(0, Number(clip.start) || 0),
            offset,
            duration,
            gain: clamp(Number(clip.gain ?? 1), 0, 2),
            ...fades,
          };
        })
        .sort((a, b) => a.start - b.start),
    })),
  };
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
