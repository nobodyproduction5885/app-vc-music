import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ACTION_IDS } from '../src/ui/actionCatalog.js';
import { consumePendingFocus } from '../src/ui/focusLifecycle.js';
import { replaceLegacyMergeButton } from '../src/ui/versionLabControls.js';

const appSource = await readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8');
const versionLabSource = await readFile(new URL('../src/ui/versionLab.js', import.meta.url), 'utf8');
const iconControlsSource = await readFile(new URL('../src/ui/iconControls.js', import.meta.url), 'utf8');
const focusLifecycleSource = await readFile(new URL('../src/ui/focusLifecycle.js', import.meta.url), 'utf8');
const versionLabControlsSource = await readFile(new URL('../src/ui/versionLabControls.js', import.meta.url), 'utf8');
const indexSource = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const stylesSource = await readFile(new URL('../styles.css', import.meta.url), 'utf8');
const stemImportSource = await readFile(new URL('../src/ui/stemImportDialog.js', import.meta.url), 'utf8');

test('every literal rendered action reference resolves to the catalog', () => {
  const sources = [appSource, versionLabSource, versionLabControlsSource, stemImportSource, indexSource];
  const references = new Set();
  const patterns = [
    /renderActionButton\(\s*['"]([^'"]+)['"]/g,
    /createActionButton\(\s*[^,]+,\s*['"]([^'"]+)['"]/g,
    /configureActionButton\(\s*[^,]+,\s*['"]([^'"]+)['"]/g,
    /data-action-id=['"]([^'"$]+)['"]/g,
    /data-direct-action=['"]([^'"$]+)['"]/g,
  ];
  for (const source of sources) {
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) references.add(match[1]);
    }
  }
  const unknown = [...references].filter((actionId) => !ACTION_IDS.includes(actionId));
  assert.deepEqual(unknown, []);
  assert.deepEqual([...references].sort(), [...ACTION_IDS].sort());
});

test('editor migration preserves stable control hooks and shared action rendering', () => {
  for (const hook of [
    "id: 'new-branch'",
    "id: 'open-commit'",
    "id: 'preview-merge'",
    "id: 'restore-version'",
    "id: 'branch-from-version'",
    "id: 'duplicate-clip'",
    "id: 'split-clip'",
    "id: 'delete-clip'",
    "'data-track-mute'",
    "'data-track-solo'",
    "'data-track-up'",
    "'data-track-down'",
    "'data-track-delete'",
    'data-clip-id=',
    'data-trim-start=',
    'data-trim-end=',
  ]) assert.match(appSource, new RegExp(hook.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  assert.match(appSource, /renderActionButton\('toggle-playback'/);
  assert.match(appSource, /shouldHandleSaveShortcut\(event\)/);
  assert.match(appSource, /shouldHandleUndoShortcut\(event\)/);
  assert.match(appSource, /shouldHandleUnmodifiedEditorShortcut\(event\)/);
  assert.doesNotMatch(appSource, /shouldSuppressGlobalShortcut\(event\)/);
  assert.match(iconControlsSource, /dialog\[open\]/);
  assert.match(appSource, /role="slider" tabindex="0" data-action-id="seek-playhead"/);
  assert.match(appSource, /role="button" aria-pressed=.*data-action-id="select-clip"/);
  assert.match(appSource, /let savingVersion = false/);
  assert.match(appSource, /updateActionButton\(commitSubmit, \{ busy: true, disabled: true \}\)/);
  assert.doesNotMatch(appSource, /Switching branches|branch tip|Branch from selected version|merging branches|Branched from/);
  assert.match(appSource, /Portable backup aborted because.*historically reachable source/);
  assert.match(appSource, /const values = readFadeValues\(\);\s*fadeTimer = setTimeout\(\(\) => saveFades\(values\), 180\)/);
  assert.match(appSource, /const trimBounds = getClipTrimBounds\(project, clip\)/);
  assert.match(appSource, /renderTrack\(project, track, timelineWidth/);
  for (const property of ['startMinimum', 'startMaximum', 'endMinimum', 'endMaximum']) {
    assert.match(appSource, new RegExp(`trimBounds\\.${property}\\.toFixed\\(2\\)`));
  }
  assert.match(appSource, /consumePendingFocus\(appRoot, snapshot\)/);
  assert.match(focusLifecycleSource, /delete root\.dataset\.pendingFocus/);
});

test('Version Lab enhancer remains idempotent and replaces the legacy merge listener', () => {
  assert.match(versionLabSource, /#open-version-lab/);
  assert.match(versionLabSource, /#export-wav/);
  assert.match(versionLabSource, /replaceLegacyMergeButton\(document, openGranularMerge\)/);
  assert.match(versionLabControlsSource, /#preview-merge:not\(\[data-version-lab-merge\]\)/);
  assert.match(versionLabControlsSource, /cloneNode\(true\)/);
  assert.match(versionLabControlsSource, /'data-version-lab-merge': 'true'/);
  assert.match(versionLabControlsSource, /replacement\.addEventListener\('click', onGranularMerge\)/);
  assert.match(versionLabControlsSource, /replacement\.focus\(\{ preventScroll: true \}\)/);
  assert.doesNotMatch(versionLabSource, /dataset\.pendingFocus/);
  assert.match(versionLabSource, /version-export-controls/);
  assert.match(versionLabSource, /Version and export controls/);
  assert.match(versionLabSource, /role="group" aria-label="Saved version graph"/);
  assert.match(versionLabSource, /id="vl-compare-results"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(versionLabSource, /id="vl-export-result"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(versionLabSource, /initTooltipController\(\)/);
  assert.doesNotMatch(versionLabSource, /createElement\(['"]button['"]\)/);
  assert.doesNotMatch(versionLabSource, /<button\b/);
});

function focusControl() {
  return {
    focusCalls: [],
    selections: [],
    focus(options) { this.focusCalls.push(options); },
    setSelectionRange(start, end) { this.selections.push([start, end]); },
  };
}

test('pending focus is consumed once and restores a stable control with caret and no scroll mutation', () => {
  const control = focusControl();
  const root = {
    dataset: { pendingFocus: '#project-name' },
    scrollLeft: 33,
    scrollTop: 44,
    querySelector: (selector) => (selector === '#project-name' ? control : null),
  };
  const result = consumePendingFocus(root, { selector: '#project-name', selectionStart: 2, selectionEnd: 5 });
  assert.equal(result, control);
  assert.deepEqual(control.focusCalls, [{ preventScroll: true }]);
  assert.deepEqual(control.selections, [[2, 5]]);
  assert.equal('pendingFocus' in root.dataset, false);
  assert.equal(root.scrollLeft, 33);
  assert.equal(root.scrollTop, 44);
});

test('a disappearing focus target clears its token and cannot focus a later recreation', () => {
  let current = null;
  const recreated = focusControl();
  const root = {
    dataset: { pendingFocus: '#delete-clip' },
    querySelector: () => current,
  };
  const snapshot = { selector: '#delete-clip', selectionStart: null, selectionEnd: null };
  assert.equal(consumePendingFocus(root, snapshot), null);
  assert.equal('pendingFocus' in root.dataset, false);
  current = recreated;
  assert.equal(consumePendingFocus(root, snapshot), null);
  assert.equal(recreated.focusCalls.length, 0);
});

function mergeButtonHarness({ focused = false, disabled = false } = {}) {
  let documentRef;
  const makeButton = (seed = {}) => {
    const attributes = new Map(seed.attributes || []);
    const listeners = new Map();
    const button = {
      tagName: 'BUTTON',
      className: seed.className || 'button compact command-control command-control--warning',
      disabled: seed.disabled ?? disabled,
      id: seed.id || 'preview-merge',
      innerHTML: seed.innerHTML || 'legacy',
      focusOptions: null,
      addEventListener(type, listener) {
        const entries = listeners.get(type) || [];
        entries.push(listener);
        listeners.set(type, entries);
      },
      cloneNode() {
        return makeButton({
          attributes: [...attributes.entries()],
          className: this.className,
          disabled: this.disabled,
          id: this.id,
          innerHTML: this.innerHTML,
        });
      },
      contains(node) { return node === this; },
      dispatch(type) { for (const listener of listeners.get(type) || []) listener({ currentTarget: this }); },
      focus(options) { this.focusOptions = options; documentRef.activeElement = this; },
      getAttribute(name) { return attributes.has(name) ? attributes.get(name) : null; },
      removeAttribute(name) { attributes.delete(name); },
      replaceWith(replacement) { documentRef.current = replacement; },
      setAttribute(name, value) { attributes.set(name, String(value)); },
      listenerCount(type) { return (listeners.get(type) || []).length; },
    };
    return button;
  };
  const original = makeButton();
  documentRef = {
    activeElement: focused ? original : null,
    current: original,
    querySelector(selector) {
      if (selector !== '#preview-merge:not([data-version-lab-merge])') return null;
      return this.current?.getAttribute('data-version-lab-merge') ? null : this.current;
    },
  };
  return { documentRef, original };
}

test('merge replacement is idempotent, removes the legacy listener, and preserves metadata without stealing focus', () => {
  const { documentRef, original } = mergeButtonHarness({ disabled: true });
  let legacyCalls = 0;
  let granularCalls = 0;
  original.addEventListener('click', () => { legacyCalls += 1; });
  const replacement = replaceLegacyMergeButton(documentRef, () => { granularCalls += 1; });
  assert.equal(documentRef.activeElement, null);
  assert.equal(replacement.id, 'preview-merge');
  assert.equal(replacement.getAttribute('data-version-lab-merge'), 'true');
  assert.equal(replacement.getAttribute('data-action-id'), 'merge-changes');
  assert.equal(replacement.getAttribute('aria-label'), 'Merge changes');
  assert.equal(replacement.disabled, true);
  assert.equal(replacement.listenerCount('click'), 1);
  replacement.dispatch('click');
  assert.equal(granularCalls, 1);
  assert.equal(legacyCalls, 0);
  assert.equal(replaceLegacyMergeButton(documentRef, () => {}), null);
  assert.equal(replacement.listenerCount('click'), 1);
});

test('a focused merge button transfers focus to its replacement without scrolling', () => {
  const { documentRef } = mergeButtonHarness({ focused: true });
  const replacement = replaceLegacyMergeButton(documentRef, () => {});
  assert.equal(documentRef.activeElement, replacement);
  assert.deepEqual(replacement.focusOptions, { preventScroll: true });
});

test('document and styles carry the reflow and accessibility contracts', () => {
  assert.doesNotMatch(indexSource, /id="app"[^>]*aria-live/);
  assert.match(indexSource, /id="toast-region"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(indexSource, /aria-labelledby="commit-dialog-title"/);
  assert.match(stylesSource, /@media \(max-width: 1100px\)/);
  assert.match(stylesSource, /@media \(pointer: coarse\)/);
  assert.match(stylesSource, /@media \(forced-colors: active\)/);
  assert.match(stylesSource, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(stylesSource, /input:nth-of-type\(2\)\) \{ display: none/);
  assert.doesNotMatch(stylesSource, /dirty-indicator span:last-child\s*\{\s*display:\s*none/);
  assert.match(stylesSource, /\.trim-start \{ top: 0; bottom: auto; \}/);
  assert.match(stylesSource, /\.trim-end \{ top: auto; bottom: 0; \}/);
});

test('issue 11 editor exposes discoverable controls and source-accurate viewport hooks', () => {
  assert.match(appSource, /id="follow-playhead" type="checkbox"/);
  assert.match(appSource, /class="command-toolbar-group clip-edit-toolbar"/);
  assert.match(appSource, /async function seekPlayback\(position\)/);
  assert.match(appSource, /centeredTimelineScrollLeft\(/);
  assert.match(appSource, /sampleClipEnvelope\(summary, clip\.offset, clip\.duration, width\)/);
  assert.match(appSource, /Math\.min\(4096, Math\.max\(64, Math\.round\(width - 8\)\)\)/);
  const inspector = appSource.split('function renderClipInspector(track, clip) {')[1]
    .split('function bindEvents() {')[0];
  assert.doesNotMatch(inspector, /id: 'split-clip'/);
  for (const id of ['split-clip', 'duplicate-clip', 'delete-clip']) {
    assert.equal(appSource.split("id: '" + id + "'").length, 2);
  }
});

test('stopped ruler seeks refresh selected Split action without needing a full rerender', () => {
  assert.match(appSource, /const canSplit = canSplitAtPlayhead\(selectedClipWithTrack\(\)\?\.clip, ui\.playhead\)/);
  assert.match(appSource, /updateActionButton\(splitButton, \{ disabled: !canSplit \}\)/);
});

test('zoom rerender recenters the live scroll surface and guards stale scroll listeners', () => {
  assert.match(appSource, /shouldSuspendTimelineFollow\(\{\s*scroller: timelineScroll,\s*currentScroller: document\.querySelector\('#timeline-scroll'\)/);
  assert.match(appSource, /restoreRenderedView\(focused, scrollState\);\s*\/\/ Zoom rerenders[\s\S]*?if \(ui\.followPlayhead && \(audio\.isPlaying \|\| ui\.seekPending\)\) updatePlayheadUi\(\);/);
});


test('mixer slider previews remain non-durable and focus survives the saved edit rerender', () => {
  const focusIdentity = appSource.match(/const identity = \[([\s\S]*?)\]\s*\.find/);
  assert.match(focusIdentity?.[1] || '', /'trackGain'/);
  assert.match(focusIdentity?.[1] || '', /'trackPan'/);
  assert.match(appSource, /data-track-gain-readout/);
  assert.match(appSource, /data-track-pan-readout/);
  assert.match(appSource, /addEventListener\('input', \(\) => previewTrackMixerValue\(input, 'gain'\)\)/);
  assert.match(appSource, /addEventListener\('input', \(\) => previewTrackMixerValue\(input, 'pan'\)\)/);
  assert.match(appSource, /addEventListener\('change', \(\) => mutateWorking\(\(project\) => \{/);
});
