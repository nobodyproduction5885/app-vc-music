const icons = {
  'apply-changes': '<path d="M4 7h10"/><path d="m11 4 3 3-3 3"/><path d="M20 17H10"/><path d="m13 14-3 3 3 3"/>',
  'arrow-down': '<path d="M12 4v16"/><path d="m6 14 6 6 6-6"/>',
  'arrow-up': '<path d="m6 10 6-6 6 6"/><path d="M12 4v16"/>',
  'branch-from-version': '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="12" r="2"/><path d="M6 7v10"/><path d="M8 7c5 0 3 5 8 5"/>',
  'branch-plus': '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><path d="M6 7v10"/><path d="M8 7c5 0 3 5 7 5"/><path d="M18 9v6"/><path d="M15 12h6"/>',
  'compare-arrows': '<path d="M4 8h14"/><path d="m15 5 3 3-3 3"/><path d="M20 16H6"/><path d="m9 13-3 3 3 3"/>',
  copy: '<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  'file-audio-import': '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5"/><path d="M9 15c2-3 4 3 6 0"/><path d="M12 11v8"/>',
  'folder-open': '<path d="M3 7h7l2 2h9l-2 10H5z"/><path d="M3 7V5h7l2 2h7v2"/>',
  'git-merge': '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="12" r="2"/><path d="M6 7v10"/><path d="M8 7c5 0 3 5 8 5"/>',
  headphones: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><path d="M4 14h4v6H6a2 2 0 0 1-2-2z"/><path d="M20 14h-4v6h2a2 2 0 0 0 2-2z"/>',
  'headphones-off': '<path d="m3 3 18 18"/><path d="M4 14v-2a8 8 0 0 1 2-5.3"/><path d="M10 4.3A8 8 0 0 1 20 12v2"/><path d="M4 14h4v4"/><path d="M16 16v4h2a2 2 0 0 0 2-2v-4h-4"/>',
  'history-restore': '<path d="M4 12a8 8 0 1 0 2.3-5.7"/><path d="M4 4v6h6"/><path d="M12 8v5l3 2"/>',
  'layers-import': '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 12 9 5 9-5"/><path d="M12 17v4"/><path d="m9 19 3 3 3-3"/>',
  magnet: '<path d="M6 4v8a6 6 0 0 0 12 0V4"/><path d="M6 8h4"/><path d="M14 8h4"/>',
  'package-download': '<path d="m4 7 8-4 8 4-8 4z"/><path d="M4 7v10l8 4 8-4V7"/><path d="M12 11v7"/><path d="m9 15 3 3 3-3"/>',
  pause: '<path d="M8 5v14"/><path d="M16 5v14"/>',
  play: '<path d="m8 5 11 7-11 7z"/>',
  record: '<circle cx="12" cy="12" r="7" fill="currentColor" stroke="none"/>',
  redo: '<path d="M20 7v6h-6"/><path d="M20 13a8 8 0 1 0-2.3 5.7"/>',
  'render-download': '<path d="M4 14c2-4 4 4 6 0s4 4 6 0 3 1 4 0"/><path d="M12 3v9"/><path d="m8 8 4 4 4-4"/><path d="M5 21h14"/>',
  revert: '<path d="M4 8h10a6 6 0 0 1 0 12H9"/><path d="m8 4-4 4 4 4"/>',
  save: '<path d="M5 3h12l2 2v16H5z"/><path d="M8 3v6h8V3"/><path d="M8 21v-7h8v7"/>',
  scissors: '<circle cx="6" cy="7" r="3"/><circle cx="6" cy="17" r="3"/><path d="m8.5 8.5 10 6"/><path d="m8.5 15.5 10-6"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  'stop-recording': '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  tag: '<path d="M3 12V4h8l10 10-7 7z"/><circle cx="8" cy="8" r="1"/>',
  'track-plus': '<path d="M4 6h10"/><path d="M4 12h8"/><path d="M4 18h6"/><path d="M18 11v8"/><path d="M14 15h8"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="m7 7 1 14h8l1-14"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  undo: '<path d="M4 7v6h6"/><path d="M4 13a8 8 0 1 1 2.3 5.7"/>',
  'version-graph': '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="12" r="2"/><path d="M6 7v10"/><path d="M8 7c5 0 3 5 8 5"/><path d="M16 12h-3"/>',
  volume: '<path d="M4 10v4h4l5 4V6L8 10z"/><path d="M16 9a4 4 0 0 1 0 6"/><path d="M18 6a8 8 0 0 1 0 12"/>',
  'volume-off': '<path d="M4 10v4h4l5 4V6L8 10z"/><path d="m17 10 4 4"/><path d="m21 10-4 4"/>',
  'waveform-download': '<path d="M3 12h2l2-6 3 12 3-9 2 6h2"/><path d="M20 4v14"/><path d="m17 15 3 3 3-3"/>',
  x: '<path d="m6 6 12 12"/><path d="m18 6-12 12"/>',
};

export const ICON_REGISTRY = Object.freeze({ ...icons });
export const ICON_KEYS = Object.freeze(Object.keys(ICON_REGISTRY));

function escapeAttribute(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function getIcon(iconKey) {
  const body = ICON_REGISTRY[iconKey];
  if (!body) throw new Error(`Unknown icon: ${iconKey}`);
  return body;
}

export function renderIcon(iconKey, options = {}) {
  const className = escapeAttribute(options.className || 'command-icon');
  const size = Number.isFinite(Number(options.size)) ? Math.max(1, Number(options.size)) : 20;
  return `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${getIcon(iconKey)}</svg>`;
}
