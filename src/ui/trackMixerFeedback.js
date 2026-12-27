// Preview a mixer slider's exact value without creating a durable edit.
// The existing change handler remains the sole persistence/undo boundary.
const mixerBounds = new Map([
  ['gain', [0, 2]],
  ['pan', [-1, 1]],
]);

export function formatMixerValue(value, kind) {
  const bounds = mixerBounds.get(kind);
  if (!bounds) throw new RangeError('Unknown mixer value kind.');
  if (value == null || String(value).trim() === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.min(bounds[1], Math.max(bounds[0], number)).toFixed(2);
}

export function previewTrackMixerValue(input, kind) {
  const formatted = formatMixerValue(input?.value, kind);
  if (formatted === null) return false;
  // Scope the update to the source track, never a sibling slider/track.
  const row = input?.closest?.('[data-track-row]');
  const readout = row?.querySelector?.(`[data-track-${kind}-readout]`);
  if (!readout) return false;
  readout.textContent = formatted;
  return true;
}
