const PRESENTATIONS = new Set(['icon-only', 'icon-plus-text', 'text-only-exception']);

const definitions = [
  { id: 'create-variation', label: 'Create variation', icon: 'branch-plus', presentation: 'icon-plus-text' },
  { id: 'save-version', label: 'Save version', icon: 'save', presentation: 'icon-plus-text', shortcut: 'Control+S' },
  {
    id: 'toggle-playback',
    label: 'Play',
    icon: 'play',
    presentation: 'icon-only',
    shortcut: 'Space',
    states: { pressed: { label: 'Pause', icon: 'pause' } },
  },
  { id: 'stop-playback', label: 'Stop', icon: 'stop', presentation: 'icon-only' },
  {
    id: 'toggle-recording',
    label: 'Start recording',
    icon: 'record',
    presentation: 'icon-only',
    states: { pressed: { label: 'Stop recording', icon: 'stop-recording', tone: 'warning' } },
  },
  { id: 'import-audio', label: 'Import audio', icon: 'file-audio-import', presentation: 'icon-only' },
  { id: 'import-stems', label: 'Import aligned stems', icon: 'layers-import', presentation: 'icon-only' },
  {
    id: 'replace-starter-tracks', label: "Use imported stems as the project's tracks", icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'Replacing proven untouched starter tracks requires an explicit readable choice.',
  },
  {
    id: 'append-stem-tracks', label: 'Keep existing tracks and append stems', icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'Preserving existing tracks must be an explicit readable import choice.',
  },
  { id: 'add-track', label: 'Add track', icon: 'track-plus', presentation: 'icon-only' },
  { id: 'open-project', label: 'Open project', icon: 'folder-open', presentation: 'icon-plus-text' },
  { id: 'backup-project', label: 'Backup project', icon: 'package-download', presentation: 'icon-plus-text' },
  { id: 'undo-working-edit', label: 'Undo working edit', icon: 'undo', presentation: 'icon-only', shortcut: 'Control+Z' },
  { id: 'redo-working-edit', label: 'Redo working edit', icon: 'redo', presentation: 'icon-only', shortcut: 'Control+Shift+Z' },
  {
    id: 'toggle-snap',
    label: 'Enable snap',
    icon: 'magnet',
    presentation: 'icon-only',
    states: { pressed: { label: 'Disable snap' } },
  },
  {
    id: 'seek-playhead',
    label: 'Seek playhead',
    icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'The timeline ruler is a direct manipulation surface.',
  },
  {
    id: 'select-track',
    label: 'Select track',
    icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'Track content and identity must remain visible on the selection surface.',
  },
  {
    id: 'toggle-track-mute',
    label: 'Mute {trackName}',
    icon: 'volume-off',
    presentation: 'icon-only',
    contextDefaults: { trackName: 'track' },
    states: { pressed: { label: 'Unmute {trackName}', icon: 'volume' } },
  },
  {
    id: 'toggle-track-solo',
    label: 'Solo {trackName}',
    icon: 'headphones',
    presentation: 'icon-only',
    contextDefaults: { trackName: 'track' },
    states: { pressed: { label: 'Remove solo from {trackName}', icon: 'headphones-off' } },
  },
  {
    id: 'move-track-up',
    label: 'Move {trackName} up',
    icon: 'arrow-up',
    presentation: 'icon-only',
    contextDefaults: { trackName: 'track' },
  },
  {
    id: 'move-track-down',
    label: 'Move {trackName} down',
    icon: 'arrow-down',
    presentation: 'icon-only',
    contextDefaults: { trackName: 'track' },
  },
  {
    id: 'delete-track',
    label: 'Delete {trackName}',
    icon: 'trash',
    presentation: 'icon-only',
    tone: 'destructive',
    contextDefaults: { trackName: 'track' },
  },
  {
    id: 'select-clip',
    label: 'Select clip',
    icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'The musical clip name and waveform remain visible as the content identity.',
  },
  {
    id: 'move-clip',
    label: 'Move clip',
    icon: null,
    presentation: 'text-only-exception',
    shortcut: 'ArrowLeft ArrowRight',
    exceptionRationale: 'The clip body is a direct timeline manipulation surface.',
  },
  {
    id: 'trim-clip-start',
    label: 'Trim clip start',
    icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'The clip edge is a direct trim handle.',
  },
  {
    id: 'trim-clip-end',
    label: 'Trim clip end',
    icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'The clip edge is a direct trim handle.',
  },
  { id: 'merge-changes', label: 'Merge changes', icon: 'git-merge', presentation: 'icon-plus-text' },
  {
    id: 'select-saved-version',
    label: 'Select saved version',
    icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'Saved-version messages and immutable identity must remain visible.',
  },
  { id: 'restore-saved-version', label: 'Restore saved version', icon: 'history-restore', presentation: 'icon-plus-text' },
  { id: 'branch-from-version', label: 'Create variation from version', icon: 'branch-from-version', presentation: 'icon-plus-text' },
  { id: 'duplicate-clip', label: 'Duplicate clip', icon: 'copy', presentation: 'icon-plus-text' },
  { id: 'split-clip', label: 'Split clip at playhead', icon: 'scissors', presentation: 'icon-plus-text', shortcut: 'S' },
  {
    id: 'delete-clip',
    label: 'Delete {clipName}',
    icon: 'trash',
    presentation: 'icon-plus-text',
    tone: 'destructive',
    contextDefaults: { clipName: 'clip' },
  },
  {
    id: 'cancel-dialog',
    label: 'Cancel',
    icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'Explicit cancellation remains visible in dialog action rows.',
  },
  {
    id: 'choose-current-conflict-resolution',
    label: 'Keep current',
    icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'A semantic conflict choice must remain explicit and readable.',
  },
  {
    id: 'choose-incoming-conflict-resolution',
    label: 'Take incoming',
    icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'A semantic conflict choice must remain explicit and readable.',
  },
  { id: 'create-merge-version', label: 'Create merge version', icon: 'git-merge', presentation: 'icon-plus-text' },
  { id: 'open-version-lab', label: 'Open Version Lab', icon: 'version-graph', presentation: 'icon-only' },
  { id: 'export-wav', label: 'Export WAV', icon: 'waveform-download', presentation: 'icon-only' },
  { id: 'close-dialog', label: 'Close dialog', icon: 'x', presentation: 'icon-only' },
  { id: 'compare-saved-versions', label: 'Compare saved versions', icon: 'compare-arrows', presentation: 'icon-plus-text' },
  { id: 'tag-release', label: 'Tag local release', icon: 'tag', presentation: 'icon-plus-text' },
  {
    id: 'delete-release',
    label: 'Delete release {releaseName}',
    icon: 'trash',
    presentation: 'icon-only',
    tone: 'destructive',
    contextDefaults: { releaseName: 'release' },
  },
  { id: 'apply-saved-version-changes', label: 'Apply saved-version changes', icon: 'apply-changes', presentation: 'icon-plus-text' },
  { id: 'revert-saved-version', label: 'Revert saved version', icon: 'revert', presentation: 'icon-plus-text' },
  {
    id: 'select-graph-version',
    label: 'Select graph version',
    icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'Graph nodes retain their visible saved-version identity.',
  },
  { id: 'create-operation-version', label: 'Create saved version', icon: 'save', presentation: 'icon-plus-text' },
  {
    id: 'toggle-export-normalization',
    label: 'Normalize export',
    icon: null,
    presentation: 'text-only-exception',
    exceptionRationale: 'Normalization is a composite technical setting with a numeric target.',
    states: { pressed: { label: 'Disable export normalization' } },
  },
  { id: 'render-and-download-wav', label: 'Render and download', icon: 'render-download', presentation: 'icon-plus-text' },
];

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}

function normalizeDefinition(definition) {
  if (!definition.id || !definition.label || !PRESENTATIONS.has(definition.presentation)) {
    throw new Error(`Invalid action definition: ${definition.id || 'unknown'}`);
  }
  if (definition.presentation === 'text-only-exception' && !definition.exceptionRationale) {
    throw new Error(`Text-only action requires an exception rationale: ${definition.id}`);
  }
  if (definition.presentation !== 'text-only-exception' && !definition.icon) {
    throw new Error(`Icon action requires an icon: ${definition.id}`);
  }
  const normalized = {
    tone: 'default',
    shortcut: null,
    exceptionRationale: null,
    contextDefaults: {},
    states: {},
    ...definition,
  };
  return deepFreeze(normalized);
}

export const ACTION_CATALOG = Object.freeze(definitions.map(normalizeDefinition));
export const ACTION_IDS = Object.freeze(ACTION_CATALOG.map((action) => action.id));
export const ACTION_BY_ID = Object.freeze(Object.fromEntries(ACTION_CATALOG.map((action) => [action.id, action])));

if (new Set(ACTION_IDS).size !== ACTION_IDS.length) throw new Error('Action IDs must be unique.');

export function getAction(actionId) {
  const action = ACTION_BY_ID[actionId];
  if (!action) throw new Error(`Unknown action: ${actionId}`);
  return action;
}

function interpolate(template, context) {
  return String(template).replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (_match, key) => String(context[key] ?? key));
}

export function resolveAction(actionId, options = {}) {
  const action = getAction(actionId);
  const stateName = options.state ?? (options.pressed ? 'pressed' : null);
  const state = stateName ? action.states[stateName] : null;
  if (stateName && !state) throw new Error(`Unknown ${actionId} state: ${stateName}`);
  const context = { ...action.contextDefaults, ...(options.context || {}) };
  const labelTemplate = options.label ?? state?.label ?? action.label;
  const presentation = options.presentation ?? action.presentation;
  if (!PRESENTATIONS.has(presentation)) throw new Error(`Unknown presentation: ${presentation}`);
  return Object.freeze({
    ...action,
    ...state,
    id: action.id,
    label: interpolate(labelTemplate, context),
    icon: options.icon ?? state?.icon ?? action.icon,
    presentation,
    tone: options.tone ?? state?.tone ?? action.tone,
    shortcut: options.shortcut ?? state?.shortcut ?? action.shortcut,
    state: stateName,
    isToggle: Object.keys(action.states).length > 0,
  });
}

export function listActionsByPresentation(presentation) {
  if (!PRESENTATIONS.has(presentation)) throw new Error(`Unknown presentation: ${presentation}`);
  return ACTION_CATALOG.filter((action) => action.presentation === presentation);
}
