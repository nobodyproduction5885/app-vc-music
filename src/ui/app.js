import { createRepository, createTrack, createId, deepClone, projectDuration, clamp } from '../domain/model.js';
import {
  applyMergeResolutions,
  checkoutBranch,
  commitMerge,
  createBranch,
  createCommit,
  diffProjects,
  firstParentHistory,
  headCommit,
  isDirty,
  previewMerge,
  restoreCommitToWorking,
} from '../domain/versionControl.js';
import {
  createWorkingHistory,
  deleteTrack,
  getClipTrimBounds,
  moveClip,
  naturalStemSort,
  recordWorkingSnapshot,
  redoWorkingSnapshot,
  reorderTrack,
  setClipFades,
  snapStepSeconds,
  snapTime,
  splitClip,
  trimClipEnd,
  trimClipStart,
  undoWorkingSnapshot,
} from '../domain/timelineEditing.js';
import {
  exportPortableRepository,
  importPortableRepository,
  loadRepository,
  getAssetBlob,
  putAssetBlob,
  saveRepository,
} from '../storage/indexedDb.js';
import { AudioEngine, microphoneErrorMessage, sha256File } from '../audio/audioEngine.js';
import { summarizeAudioBuffer, sampleClipEnvelope } from '../audio/waveformEnvelope.js';
import { canSplitAtPlayhead, centeredTimelineScrollLeft, shouldSuspendTimelineFollow } from './timelineViewport.js';
import {
  configureActionButton,
  renderActionButton,
  shouldHandleSaveShortcut,
  shouldHandleUndoShortcut,
  shouldHandleUnmodifiedEditorShortcut,
  updateActionButton,
} from './iconControls.js';
import { consumePendingFocus } from './focusLifecycle.js';
import { initTooltipController } from './tooltipController.js';
import { applyStemImport } from '../domain/stemImport.js';
import { runStemImport } from './stemImportDialog.js';
import { previewTrackMixerValue } from './trackMixerFeedback.js';

const BASE_PIXELS_PER_SECOND = 28;
const MIN_TIMELINE_SECONDS = 60;
const appRoot = document.querySelector('#app');
const fileInput = document.querySelector('#audio-file-input');
const stemInput = document.querySelector('#stem-file-input');
const projectFileInput = document.querySelector('#project-file-input');
const commitDialog = document.querySelector('#commit-dialog');
const commitForm = document.querySelector('#commit-form');
const commitMessage = document.querySelector('#commit-message');
const commitSubmit = document.querySelector('#commit-submit');
const commitCancel = commitForm.querySelector('[value="cancel"]');
const mergeDialog = document.querySelector('#merge-dialog');
const mergeContent = document.querySelector('#merge-dialog-content');
const nameDialog = document.querySelector('#name-dialog');
const nameForm = document.querySelector('#name-form');
const nameDialogTitle = document.querySelector('#name-dialog-title');
const nameDialogDescription = document.querySelector('#name-dialog-description');
const nameDialogInput = document.querySelector('#name-dialog-input');
const toastRegion = document.querySelector('#toast-region');

initTooltipController();
document.querySelectorAll('button[data-action-id]').forEach((button) => {
  configureActionButton(button, button.dataset.actionId);
});

const audio = new AudioEngine();
let savingVersion = false;
let importingStems = false;
let transportEpoch = 0;
const waveformSummaryCache = new Map();

const ui = {
  repository: null,
  selectedTrackId: null,
  selectedClipId: null,
  selectedCommitId: null,
  playhead: 0,
  playAnimation: null,
  seekPending: false,
  followPlayhead: true,
  programmaticScrollLeft: null,
  mergePreview: null,
  recorder: null,
  recordingStream: null,
  recordingChunks: [],
  recording: false,
  zoom: 1,
  snapEnabled: true,
  snapSubdivision: 4,
  workingHistory: null,
  drag: null,
  nameResolver: null,
};

function pixelsPerSecond() {
  return BASE_PIXELS_PER_SECOND * ui.zoom;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function shortId(id) {
  return id ? id.replace(/^commit_/, '').slice(0, 8) : '—';
}

function formatTime(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(safe / 60);
  const remainder = safe - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${remainder.toFixed(1).padStart(4, '0')}`;
}

function formatDate(iso) {
  return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function focusSnapshot() {
  const active = document.activeElement;
  if (!active || !appRoot.contains(active)) return null;
  let selector = active.id ? `#${CSS.escape(active.id)}` : null;
  if (!selector) {
    const identity = ['trackName', 'trackMute', 'trackSolo', 'trackUp', 'trackDown', 'trackDelete', 'trackGain', 'trackPan', 'commitId', 'clipId', 'trimStart', 'trimEnd']
      .find((key) => active.dataset?.[key]);
    if (identity) selector = `[data-${identity.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}="${CSS.escape(active.dataset[identity])}"]`;
  }
  if (!selector) return null;
  return {
    selector,
    selectionStart: typeof active.selectionStart === 'number' ? active.selectionStart : null,
    selectionEnd: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
  };
}

function restoreRenderedView(snapshot, scrollState) {
  const timeline = document.querySelector('#timeline-scroll');
  const sidebar = document.querySelector('.sidebar');
  if (timeline && scrollState.timeline) {
    ui.programmaticScrollLeft = Math.max(0, Math.min(scrollState.timeline.left, timeline.scrollWidth - timeline.clientWidth));
    timeline.scrollLeft = ui.programmaticScrollLeft;
    timeline.scrollTop = scrollState.timeline.top;
  }
  if (sidebar) sidebar.scrollTop = scrollState.sidebarTop;
  consumePendingFocus(appRoot, snapshot);
}

function toast(message, type = '') {
  const element = document.createElement('div');
  element.className = `toast ${type}`.trim();
  element.textContent = message;
  toastRegion.append(element);
  setTimeout(() => element.remove(), 3200);
}

function requestVariationName({ title, description, initial }) {
  if (ui.nameResolver) throw new Error('A variation name is already being requested.');
  nameDialogTitle.textContent = title;
  nameDialogDescription.textContent = description;
  nameDialogInput.value = initial;
  nameDialog.showModal();
  requestAnimationFrame(() => nameDialogInput.select());
  return new Promise((resolve) => { ui.nameResolver = resolve; });
}

nameForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const cancelled = event.submitter?.value === 'cancel';
  const value = cancelled ? null : nameDialogInput.value.trim();
  if (!cancelled && !value) {
    nameDialogInput.setCustomValidity('Enter a variation name.');
    nameDialogInput.reportValidity();
    return;
  }
  nameDialogInput.setCustomValidity('');
  const resolve = ui.nameResolver;
  ui.nameResolver = null;
  nameDialog.close();
  resolve?.(value);
});

nameDialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  const resolve = ui.nameResolver;
  ui.nameResolver = null;
  nameDialog.close();
  resolve?.(null);
});

async function persist() {
  ui.repository.updatedAt = new Date().toISOString();
  await saveRepository(ui.repository);
}

function resetWorkingHistory() {
  ui.workingHistory = createWorkingHistory(ui.repository.working);
}

async function mutateWorking(mutator, options = {}) {
  const previousWorking = deepClone(ui.repository.working);
  const previousHistory = deepClone(ui.workingHistory);
  try {
    await mutator(ui.repository.working);
    ui.repository.working = recordWorkingSnapshot(ui.workingHistory, ui.repository.working);
    await persist();
    if (options.render !== false) render();
    return true;
  } catch (error) {
    ui.repository.working = previousWorking;
    ui.workingHistory = previousHistory;
    if (options.report !== false) toast(`Edit could not be saved: ${error.message}`, 'error');
    if (options.render !== false) render();
    return false;
  }
}

async function undoWorking() {
  const previous = deepClone(ui.workingHistory);
  const snapshot = undoWorkingSnapshot(ui.workingHistory);
  if (!snapshot) return toast('Nothing to undo.');
  const current = ui.repository.working;
  ui.repository.working = snapshot;
  try {
    await persist();
    ensureSelection();
    render();
  } catch (error) {
    ui.repository.working = current;
    ui.workingHistory = previous;
    toast(`Undo could not be saved: ${error.message}`, 'error');
  }
}

async function redoWorking() {
  const previous = deepClone(ui.workingHistory);
  const snapshot = redoWorkingSnapshot(ui.workingHistory);
  if (!snapshot) return toast('Nothing to redo.');
  const current = ui.repository.working;
  ui.repository.working = snapshot;
  try {
    await persist();
    ensureSelection();
    render();
  } catch (error) {
    ui.repository.working = current;
    ui.workingHistory = previous;
    toast(`Redo could not be saved: ${error.message}`, 'error');
  }
}

function selectedTrack() {
  return ui.repository.working.tracks.find((track) => track.id === ui.selectedTrackId) ?? null;
}

function selectedClipWithTrack() {
  for (const track of ui.repository.working.tracks) {
    const clip = track.clips.find((item) => item.id === ui.selectedClipId);
    if (clip) return { track, clip };
  }
  return null;
}

function ensureSelection() {
  const project = ui.repository.working;
  if (!project.tracks.some((track) => track.id === ui.selectedTrackId)) {
    ui.selectedTrackId = project.tracks[0]?.id ?? null;
  }
  if (ui.selectedClipId && !selectedClipWithTrack()) ui.selectedClipId = null;
  const currentHead = ui.repository.branches[ui.repository.head];
  if (!ui.selectedCommitId || !ui.repository.commits[ui.selectedCommitId]) {
    ui.selectedCommitId = currentHead ?? null;
  }
}

function render() {
  const focused = focusSnapshot();
  if (focused) appRoot.dataset.pendingFocus = focused.selector;
  else delete appRoot.dataset.pendingFocus;
  const currentTimeline = document.querySelector('#timeline-scroll');
  const currentSidebar = document.querySelector('.sidebar');
  const scrollState = {
    timeline: currentTimeline ? { left: currentTimeline.scrollLeft, top: currentTimeline.scrollTop } : null,
    sidebarTop: currentSidebar?.scrollTop ?? 0,
  };
  ensureSelection();
  const repository = ui.repository;
  const project = repository.working;
  const dirty = isDirty(repository);
  const pps = pixelsPerSecond();
  const timelineSeconds = Math.max(MIN_TIMELINE_SECONDS, Math.ceil(projectDuration(project) + 10));
  const timelineWidth = timelineSeconds * pps;
  const history = firstParentHistory(repository);
  const chosenCommit = ui.selectedCommitId ? repository.commits[ui.selectedCommitId] : null;
  const diffBase = chosenCommit?.snapshot ?? headCommit(repository)?.snapshot ?? null;
  const changes = diffProjects(diffBase, project);
  const selected = selectedClipWithTrack();
  const branchNames = Object.keys(repository.branches).sort((a, b) => (a === 'main' ? -1 : b === 'main' ? 1 : a.localeCompare(b)));
  const mergeBranches = branchNames.filter((branch) => branch !== repository.head && repository.branches[branch]);

  appRoot.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand"><div class="brand-mark">V</div><span>VC Music</span></div>
        <input class="project-name" id="project-name" value="${escapeHtml(project.name)}" aria-label="Project name" />
        <div class="spacer"></div>
        <div class="dirty-indicator ${dirty ? '' : 'clean'}" title="${dirty ? 'Working tree has uncommitted changes' : 'Working tree matches variation tip'}">
          <span class="dirty-dot"></span><span>${dirty ? 'Uncommitted' : 'Saved'}</span>
        </div>
        <div class="divider"></div>
        <div class="branch-cluster">
          <span class="branch-label">Variation</span>
          <select class="select" id="branch-select" aria-label="Current variation">
            ${branchNames.map((branch) => `<option value="${escapeHtml(branch)}" ${branch === repository.head ? 'selected' : ''}>${escapeHtml(branch)}</option>`).join('')}
          </select>
          ${renderActionButton('create-variation', { id: 'new-branch', className: 'button compact' })}
        </div>
        ${renderActionButton('save-version', { id: 'open-commit', className: 'button primary' })}
      </header>

      <section class="transport" aria-label="Transport and project controls">
        <div class="command-toolbar-group" role="group" aria-label="Playback controls">
          ${renderActionButton('toggle-playback', { id: 'play-button', className: 'button transport-button', pressed: audio.isPlaying })}
          ${renderActionButton('stop-playback', { id: 'stop-button', className: 'button transport-button ghost' })}
        </div>
        <div class="transport-time" id="transport-time">${formatTime(ui.playhead)}</div>
        <div class="divider"></div>
        <label class="tempo-control">BPM <input class="number-input" id="bpm-input" type="number" min="30" max="300" step="1" value="${project.bpm}" /></label>
        <div class="spacer"></div>
        <div class="command-toolbar-group" role="group" aria-label="Recording and import controls">
          ${renderActionButton('toggle-recording', { id: 'record-audio', className: `button ${ui.recording ? 'danger' : ''}`, pressed: ui.recording })}
          ${renderActionButton('import-audio', { id: 'import-audio', className: 'button' })}
          ${renderActionButton('import-stems', { id: 'import-stems', className: 'button' })}
          ${renderActionButton('add-track', { id: 'add-track', className: 'button' })}
        </div>
        <div class="command-toolbar-group" role="group" aria-label="Project file controls">
          ${renderActionButton('open-project', { id: 'import-project', className: 'button ghost' })}
          ${renderActionButton('backup-project', { id: 'export-project', className: 'button ghost' })}
        </div>
      </section>

      <main class="workspace">
        <section class="editor">
          <div class="editor-toolbar">
            <span class="branch-label">Timeline</span>
            <div class="command-toolbar-group" role="group" aria-label="Working edit controls">
              ${renderActionButton('undo-working-edit', { id: 'undo-edit', className: 'button compact ghost', disabled: !ui.workingHistory?.past.length })}
              ${renderActionButton('redo-working-edit', { id: 'redo-edit', className: 'button compact ghost', disabled: !ui.workingHistory?.future.length })}
              ${renderActionButton('toggle-snap', { id: 'snap-enabled', className: 'button compact ghost', pressed: ui.snapEnabled })}
            </div>
            <label class="toolbar-control">Grid
              <select class="select compact-select" id="snap-subdivision" aria-label="Snap subdivision">
                ${[1, 2, 4, 8].map((value) => `<option value="${value}" ${value === ui.snapSubdivision ? 'selected' : ''}>1/${value} beat</option>`).join('')}
              </select>
            </label>
            <label class="toolbar-control"><input id="follow-playhead" type="checkbox" ${ui.followPlayhead ? 'checked' : ''} /> Follow playhead</label>
            <label class="toolbar-control">Zoom <input id="timeline-zoom" type="range" min="0.5" max="3" step="0.25" value="${ui.zoom}" aria-label="Timeline zoom" /></label>
            <div class="command-toolbar-group clip-edit-toolbar" role="group" aria-label="Clip editing controls">
              <span class="branch-label">Clip edit</span>
              ${renderActionButton('duplicate-clip', { id: 'duplicate-clip', className: 'button compact', disabled: !selected })}
              ${renderActionButton('split-clip', { id: 'split-clip', className: 'button compact', disabled: !canSplitAtPlayhead(selected?.clip, ui.playhead) })}
              ${renderActionButton('delete-clip', { id: 'delete-clip', className: 'button compact danger ghost', context: { clipName: selected?.clip.name || 'clip' }, disabled: !selected })}
            </div>
            <span class="branch-label editor-summary">${project.tracks.length} tracks · ${Object.keys(project.assets).length} sources · ${history.length} versions</span>
          </div>
          <div class="timeline-scroll" id="timeline-scroll">
            <div class="timeline-inner" style="width:calc(var(--track-label-width) + ${timelineWidth}px); --second-width:${pps}px">
              <div class="ruler-row">
                <div class="ruler-label">Time</div>
                <div class="ruler" id="ruler" role="slider" tabindex="0" data-action-id="seek-playhead" aria-label="Seek playhead" aria-valuemin="0" aria-valuemax="${timelineSeconds}" aria-valuenow="${ui.playhead.toFixed(2)}" aria-valuetext="${formatTime(ui.playhead)}" style="width:${timelineWidth}px">
                  ${Array.from({ length: Math.ceil(timelineSeconds / 5) + 1 }, (_, index) => {
                    const second = index * 5;
                    return `<span class="ruler-tick" style="left:${second * pps}px">${formatTime(second)}</span>`;
                  }).join('')}
                </div>
              </div>

              ${project.tracks.map((track, index) => renderTrack(project, track, timelineWidth, index, project.tracks.length)).join('')}
              <div class="playhead" id="playhead" style="left:calc(var(--track-label-width) + ${ui.playhead * pps}px)"></div>
            </div>
          </div>
        </section>

        <aside class="sidebar" aria-label="Version control and inspector">
          <section class="side-section">
            <h2>Variations</h2>
            <div class="side-row">
              <select class="select" id="merge-branch" aria-label="Variation to merge" ${mergeBranches.length ? '' : 'disabled'}>
                ${mergeBranches.length ? mergeBranches.map((branch) => `<option value="${escapeHtml(branch)}">${escapeHtml(branch)}</option>`).join('') : '<option>No mergeable variations</option>'}
              </select>
              ${renderActionButton('merge-changes', { id: 'preview-merge', className: 'button compact', disabled: !mergeBranches.length })}
            </div>
            <p class="empty-note">Merges use a conservative three-way strategy. Independent track changes merge automatically; overlapping track edits require your choice.</p>
          </section>

          <section class="side-section">
            <h2>Version history</h2>
            <div class="commit-list">
              ${history.length ? history.map((commit) => `
                <button type="button" class="commit-item ${commit.id === ui.selectedCommitId ? 'selected' : ''}" data-action-id="select-saved-version" data-commit-id="${commit.id}" aria-pressed="${commit.id === ui.selectedCommitId}">
                  <span class="commit-message">${escapeHtml(commit.message)}</span>
                  <span class="commit-meta">${shortId(commit.id)} · ${escapeHtml(formatDate(commit.createdAt))}${commit.parents.length > 1 ? ' · merge' : ''}</span>
                </button>`).join('') : '<p class="empty-note">No versions yet.</p>'}
            </div>
            ${chosenCommit ? `<div class="side-row history-actions">${renderActionButton('restore-saved-version', { id: 'restore-version', className: 'button compact' })}${renderActionButton('branch-from-version', { id: 'branch-from-version', className: 'button compact ghost' })}</div>` : ''}
          </section>

          <section class="side-section">
            <h2>Changes vs selected version</h2>
            <div class="diff-list">
              ${changes.slice(0, 18).map((change) => `<div class="diff-item">${escapeHtml(change.label)}</div>`).join('')}
              ${changes.length > 18 ? `<div class="empty-note">+ ${changes.length - 18} more changes</div>` : ''}
            </div>
          </section>

          <section class="side-section">
            <h2>Clip inspector</h2>
            ${selected ? renderClipInspector(selected.track, selected.clip) : '<p class="empty-note">Select an audio clip to edit its timing and gain.</p>'}
          </section>
        </aside>
      </main>

      <footer class="statusbar">
        <span>Local-first prototype</span><span>·</span>
        <span>Variation ${escapeHtml(repository.head)} @ ${shortId(repository.branches[repository.head])}</span><span>·</span>
        <span>${dirty ? 'working changes not yet versioned' : 'working tree saved'}</span>
        <div class="spacer"></div>
        <span>Space: play/pause · Ctrl/Cmd+S: save version · Ctrl/Cmd+Z: undo · arrows: nudge clip</span>
      </footer>
    </div>
  `;

  bindEvents();
  drawWaveforms();
  restoreRenderedView(focused, scrollState);
  // Zoom rerenders replace the scroll container. Recenter the CURRENT timeline
  // after restoring its view, before asynchronous scroll events are dispatched.
  if (ui.followPlayhead && (audio.isPlaying || ui.seekPending)) updatePlayheadUi();
}

function renderTrack(project, track, timelineWidth, trackIndex, trackCount) {
  const isSelected = track.id === ui.selectedTrackId;
  const pps = pixelsPerSecond();
  return `
    <div class="track-row" data-track-row="${track.id}">
      <div class="track-header ${isSelected ? 'selected' : ''}" data-action-id="select-track" data-select-track="${track.id}" aria-current="${isSelected}" aria-label="Select track ${escapeHtml(track.name)}">
        <input class="track-name" data-track-name="${track.id}" value="${escapeHtml(track.name)}" aria-label="Track name for ${escapeHtml(track.name)}" />
        <div class="track-buttons">
          ${renderActionButton('toggle-track-mute', { className: `track-button ${track.mute ? 'active' : ''}`, context: { trackName: track.name }, pressed: track.mute, attributes: { 'data-track-mute': track.id } })}
          ${renderActionButton('toggle-track-solo', { className: `track-button ${track.solo ? 'active' : ''}`, context: { trackName: track.name }, pressed: track.solo, attributes: { 'data-track-solo': track.id } })}
          ${renderActionButton('move-track-up', { className: 'track-button', context: { trackName: track.name }, disabled: trackIndex === 0, attributes: { 'data-track-up': track.id } })}
          ${renderActionButton('move-track-down', { className: 'track-button', context: { trackName: track.name }, disabled: trackIndex === trackCount - 1, attributes: { 'data-track-down': track.id } })}
          ${renderActionButton('delete-track', { className: 'track-button danger', context: { trackName: track.name }, attributes: { 'data-track-delete': track.id } })}
        </div>
        <div class="track-sliders">
          <span aria-hidden="true">VOL</span><input data-track-gain="${track.id}" type="range" min="0" max="2" step="0.01" value="${track.gain}" aria-label="${escapeHtml(track.name)} volume" />
          <span aria-hidden="true">PAN</span><input data-track-pan="${track.id}" type="range" min="-1" max="1" step="0.01" value="${track.pan}" aria-label="${escapeHtml(track.name)} pan" />
        </div>
        <div class="track-meta">${track.clips.length} clip${track.clips.length === 1 ? '' : 's'} · gain <span data-track-gain-readout="${track.id}">${track.gain.toFixed(2)}</span> · pan <span data-track-pan-readout="${track.id}">${track.pan.toFixed(2)}</span></div>
      </div>
      <div class="track-lane ${isSelected ? 'selected-lane' : ''}" data-lane="${track.id}" style="width:${timelineWidth}px">
        ${track.clips.map((clip) => {
          const width = Math.max(18, clip.duration * pps);
          const left = clip.start * pps;
          const trimBounds = getClipTrimBounds(project, clip);
          return `<div class="clip-shell" data-clip-shell="${clip.id}" style="left:${left}px;width:${width}px">
            <div class="clip ${clip.id === ui.selectedClipId ? 'selected' : ''}" tabindex="0" role="button" aria-pressed="${clip.id === ui.selectedClipId}" aria-label="${escapeHtml(clip.name)}, starts ${formatTime(clip.start)}, duration ${clip.duration.toFixed(2)} seconds" data-action-id="select-clip" data-direct-action="move-clip" data-clip-id="${clip.id}" data-track-id="${track.id}">
              <span class="clip-name">${escapeHtml(clip.name)}</span>
              <canvas data-waveform="${clip.assetHash}" width="${Math.min(4096, Math.max(64, Math.round(width - 8)))}" height="50" aria-hidden="true"></canvas>
              <span class="fade-visual fade-in" style="width:${Math.min(100, clip.fadeIn / clip.duration * 100)}%"></span>
              <span class="fade-visual fade-out" style="width:${Math.min(100, clip.fadeOut / clip.duration * 100)}%"></span>
            </div>
            <span class="trim-handle trim-start" tabindex="0" role="slider" aria-orientation="horizontal" aria-valuemin="${trimBounds.startMinimum.toFixed(2)}" aria-valuemax="${trimBounds.startMaximum.toFixed(2)}" aria-valuenow="${clip.start.toFixed(2)}" aria-valuetext="Starts ${formatTime(clip.start)}" data-action-id="trim-clip-start" data-trim-start="${clip.id}" data-track-id="${track.id}" aria-label="Trim start of ${escapeHtml(clip.name)}" data-tooltip="Trim clip start"></span>
            <span class="trim-handle trim-end" tabindex="0" role="slider" aria-orientation="horizontal" aria-valuemin="${trimBounds.endMinimum.toFixed(2)}" aria-valuemax="${trimBounds.endMaximum.toFixed(2)}" aria-valuenow="${(clip.start + clip.duration).toFixed(2)}" aria-valuetext="Ends ${formatTime(clip.start + clip.duration)}" data-action-id="trim-clip-end" data-trim-end="${clip.id}" data-track-id="${track.id}" aria-label="Trim end of ${escapeHtml(clip.name)}" data-tooltip="Trim clip end"></span>
          </div>`;
        }).join('')}
      </div>
    </div>`;
}

function renderClipInspector(track, clip) {
  const asset = ui.repository.working.assets[clip.assetHash];
  return `
    <div class="inspector-grid">
      <span class="inspector-label">Track</span><span>${escapeHtml(track.name)}</span>
      <label for="clip-name-input">Clip</label><input id="clip-name-input" value="${escapeHtml(clip.name)}" />
      <label for="clip-start-input">Start</label><input id="clip-start-input" type="number" min="0" step="0.01" value="${clip.start.toFixed(2)}" />
      <label for="clip-offset-input">Offset</label><input id="clip-offset-input" type="number" min="0" step="0.01" value="${clip.offset.toFixed(2)}" />
      <label for="clip-duration-input">Duration</label><input id="clip-duration-input" type="number" min="0.01" max="${Math.max(0.01, (asset?.duration ?? clip.duration) - clip.offset)}" step="0.01" value="${clip.duration.toFixed(2)}" />
      <label for="clip-gain-input">Gain</label><input id="clip-gain-input" type="number" min="0" max="2" step="0.01" value="${clip.gain.toFixed(2)}" />
      <label for="clip-fade-in-input">Fade in</label><input id="clip-fade-in-input" type="number" min="0" max="${clip.duration}" step="0.01" value="${Number(clip.fadeIn || 0).toFixed(2)}" />
      <label for="clip-fade-out-input">Fade out</label><input id="clip-fade-out-input" type="number" min="0" max="${clip.duration}" step="0.01" value="${Number(clip.fadeOut || 0).toFixed(2)}" />
      <label>Asset</label><span title="${escapeHtml(clip.assetHash)}">${escapeHtml(asset?.name ?? 'Missing asset')}</span>
    </div>

  `;
}

function bindEvents() {
  document.querySelector('#project-name')?.addEventListener('change', (event) =>
    mutateWorking((project) => { project.name = event.target.value.trim() || 'Untitled Song'; }));
  document.querySelector('#project-name')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.currentTarget.dispatchEvent(new Event('change', { bubbles: true }));
  });

  document.querySelector('#bpm-input')?.addEventListener('change', (event) =>
    mutateWorking((project) => { project.bpm = clamp(Number(event.target.value) || 120, 30, 300); }));

  document.querySelector('#undo-edit')?.addEventListener('click', undoWorking);
  document.querySelector('#redo-edit')?.addEventListener('click', redoWorking);
  document.querySelector('#snap-enabled')?.addEventListener('click', () => {
    ui.snapEnabled = !ui.snapEnabled;
    render();
  });
  document.querySelector('#snap-subdivision')?.addEventListener('change', (event) => {
    ui.snapSubdivision = Number(event.target.value) || 4;
    render();
  });
  document.querySelector('#timeline-zoom')?.addEventListener('input', (event) => {
    ui.zoom = Number(event.target.value) || 1;
    render();
  });
  document.querySelector('#follow-playhead')?.addEventListener('change', (event) => {
    ui.followPlayhead = event.target.checked;
    if (ui.followPlayhead) updatePlayheadUi();
  });
  const timelineScroll = document.querySelector('#timeline-scroll');
  timelineScroll?.addEventListener('scroll', () => {
    // A detached timeline may still dispatch an event after render() replaces
    // it. Only user movement of the connected CURRENT timeline suspends Follow.
    if (!shouldSuspendTimelineFollow({
      scroller: timelineScroll,
      currentScroller: document.querySelector('#timeline-scroll'),
      isPlaying: audio.isPlaying,
      followEnabled: ui.followPlayhead,
      programmaticScrollLeft: ui.programmaticScrollLeft,
    })) return;
    ui.followPlayhead = false;
    const follow = document.querySelector('#follow-playhead');
    if (follow) follow.checked = false;
  });

  document.querySelector('#branch-select')?.addEventListener('change', async (event) => {
    const target = event.target.value;
    if (target === ui.repository.head) return;
    if (isDirty(ui.repository) && !confirm('You have uncommitted changes. Switching variations will replace the working timeline. Continue?')) {
      render();
      return;
    }
    const previous = deepClone(ui.repository);
    ++transportEpoch;
    ui.seekPending = false;
    audio.stop();
    stopPlayAnimation();
    try {
      checkoutBranch(ui.repository, target);
      ui.playhead = 0;
      ui.selectedClipId = null;
      ui.selectedTrackId = ui.repository.working.tracks[0]?.id ?? null;
      ui.selectedCommitId = ui.repository.branches[target];
      await persist();
      resetWorkingHistory();
      render();
    } catch (error) {
      ui.repository = previous;
      resetWorkingHistory();
      render();
      toast(`Variation switch failed; the prior working state was restored: ${error.message}`, 'error');
    }
  });

  document.querySelector('#new-branch')?.addEventListener('click', async () => {
    const proposed = await requestVariationName({
      title: 'New variation',
      description: 'The new variation starts at the current saved version and preserves your working edits.',
      initial: 'experiment',
    });
    if (!proposed) return;
    const previous = deepClone(ui.repository);
    try {
      createBranch(ui.repository, proposed);
      ui.repository.head = proposed.trim();
      ui.selectedCommitId = ui.repository.branches[ui.repository.head];
      await persist();
      render();
      toast(`Created and switched to ${proposed.trim()}`);
    } catch (error) {
      ui.repository = previous;
      toast(error.message, 'error');
      render();
    }
  });

  document.querySelector('#open-commit')?.addEventListener('click', openCommitDialog);
  document.querySelector('#record-audio')?.addEventListener('click', toggleRecording);
  document.querySelector('#import-audio')?.addEventListener('click', () => fileInput.click());
  document.querySelector('#import-stems')?.addEventListener('click', () => stemInput.click());
  document.querySelector('#add-track')?.addEventListener('click', addTrack);
  document.querySelector('#import-project')?.addEventListener('click', () => projectFileInput.click());
  document.querySelector('#export-project')?.addEventListener('click', exportProject);

  document.querySelector('#play-button')?.addEventListener('click', togglePlayback);
  document.querySelector('#stop-button')?.addEventListener('click', stopPlayback);

  const ruler = document.querySelector('#ruler');
  ruler?.addEventListener('click', (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    void seekPlayback(snapTime((event.clientX - rect.left) / pixelsPerSecond(), ui.repository.working.bpm, ui.snapSubdivision, ui.snapEnabled));
  });
  ruler?.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const max = Number(ruler.getAttribute('aria-valuemax')) || MIN_TIMELINE_SECONDS;
    if (event.key === 'Home') ui.playhead = 0;
    else if (event.key === 'End') ui.playhead = max;
    else {
      const step = snapStepSeconds(ui.repository.working.bpm, ui.snapSubdivision) * (event.shiftKey ? 4 : 1);
      ui.playhead = clamp(ui.playhead + (event.key === 'ArrowLeft' ? -step : step), 0, max);
    }
    void seekPlayback(ui.playhead);
  });

  document.querySelectorAll('[data-select-track]').forEach((element) => {
    element.addEventListener('click', (event) => {
      if (event.target.closest('button, input')) return;
      ui.selectedTrackId = element.dataset.selectTrack;
      render();
    });
    element.addEventListener('focusin', () => {
      if (ui.selectedTrackId === element.dataset.selectTrack) return;
      ui.selectedTrackId = element.dataset.selectTrack;
      document.querySelectorAll('[data-select-track]').forEach((header) => {
        const selected = header === element;
        header.classList.toggle('selected', selected);
        header.setAttribute('aria-current', String(selected));
        document.querySelector(`[data-lane="${CSS.escape(header.dataset.selectTrack)}"]`)?.classList.toggle('selected-lane', selected);
      });
    });
  });

  document.querySelectorAll('[data-track-name]').forEach((input) => {
    input.addEventListener('change', () => mutateWorking((project) => {
      const track = project.tracks.find((item) => item.id === input.dataset.trackName);
      if (track) track.name = input.value.trim() || 'Audio Track';
    }));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });

  document.querySelectorAll('[data-track-mute]').forEach((button) => {
    button.addEventListener('click', () => mutateWorking((project) => {
      const track = project.tracks.find((item) => item.id === button.dataset.trackMute);
      if (track) track.mute = !track.mute;
    }));
  });

  document.querySelectorAll('[data-track-solo]').forEach((button) => {
    button.addEventListener('click', () => mutateWorking((project) => {
      const track = project.tracks.find((item) => item.id === button.dataset.trackSolo);
      if (track) track.solo = !track.solo;
    }));
  });

  document.querySelectorAll('[data-track-gain]').forEach((input) => {
    input.addEventListener('input', () => previewTrackMixerValue(input, 'gain'));
    input.addEventListener('change', () => mutateWorking((project) => {
      const track = project.tracks.find((item) => item.id === input.dataset.trackGain);
      if (track) track.gain = clamp(Number(input.value), 0, 2);
    }));
  });

  document.querySelectorAll('[data-track-pan]').forEach((input) => {
    input.addEventListener('input', () => previewTrackMixerValue(input, 'pan'));
    input.addEventListener('change', () => mutateWorking((project) => {
      const track = project.tracks.find((item) => item.id === input.dataset.trackPan);
      if (track) track.pan = clamp(Number(input.value), -1, 1);
    }));
  });

  document.querySelectorAll('[data-track-up]').forEach((button) => button.addEventListener('click', () =>
    mutateWorking((project) => reorderTrack(project, button.dataset.trackUp, -1))));
  document.querySelectorAll('[data-track-down]').forEach((button) => button.addEventListener('click', () =>
    mutateWorking((project) => reorderTrack(project, button.dataset.trackDown, 1))));
  document.querySelectorAll('[data-track-delete]').forEach((button) => button.addEventListener('click', async () => {
    const track = ui.repository.working.tracks.find((item) => item.id === button.dataset.trackDelete);
    if (!track || !confirm(`Delete track “${track.name}” and its working clips? Saved versions and audio history remain intact.`)) return;
    const deleted = await mutateWorking((project) => deleteTrack(project, track.id));
    if (deleted) {
      ui.selectedTrackId = ui.repository.working.tracks[0]?.id ?? null;
      ui.selectedClipId = null;
      render();
    }
  }));

  document.querySelectorAll('.clip[data-clip-id]').forEach((clipElement) => {
    clipElement.addEventListener('click', (event) => {
      event.stopPropagation();
      ui.selectedClipId = clipElement.dataset.clipId;
      ui.selectedTrackId = clipElement.dataset.trackId;
      render();
    });
    clipElement.addEventListener('keydown', (event) => {
      if (event.target !== clipElement || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      ui.selectedClipId = clipElement.dataset.clipId;
      ui.selectedTrackId = clipElement.dataset.trackId;
      render();
    });
    clipElement.addEventListener('keydown', (event) => {
      if (event.target === clipElement) handleClipKeyboardShortcut(event);
    });
    clipElement.addEventListener('pointerdown', beginClipPointerInteraction);
  });

  document.querySelectorAll('[data-trim-start], [data-trim-end]').forEach((handle) => {
    handle.addEventListener('pointerdown', beginClipPointerInteraction);
    handle.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const clipId = handle.dataset.trimStart ?? handle.dataset.trimEnd;
      const found = selectedClipWithTrack()?.clip?.id === clipId
        ? selectedClipWithTrack()
        : ui.repository.working.tracks.flatMap((track) => track.clips.map((clip) => ({ track, clip })))
          .find(({ clip }) => clip.id === clipId);
      if (!found) return;
      const step = snapStepSeconds(ui.repository.working.bpm, ui.snapSubdivision) * (event.shiftKey ? 4 : 1);
      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      mutateWorking((project) => {
        const snap = { enabled: ui.snapEnabled, subdivision: ui.snapSubdivision };
        if (handle.hasAttribute('data-trim-start')) trimClipStart(project, found.clip.id, found.clip.start + direction * step, snap);
        else trimClipEnd(project, found.clip.id, found.clip.start + found.clip.duration + direction * step, snap);
      });
    });
  });

  document.querySelectorAll('[data-lane]').forEach((lane) => {
    lane.addEventListener('click', (event) => {
      if (event.target.closest('[data-clip-shell]')) return;
      ui.selectedTrackId = lane.dataset.lane;
      const rect = lane.getBoundingClientRect();
      const nextPosition = snapTime((event.clientX - rect.left) / pixelsPerSecond(), ui.repository.working.bpm, ui.snapSubdivision, ui.snapEnabled);
      void seekPlayback(nextPosition);
      render();
    });
  });

  document.querySelectorAll('[data-commit-id]').forEach((button) => {
    button.addEventListener('click', () => {
      ui.selectedCommitId = button.dataset.commitId;
      render();
    });
  });

  document.querySelector('#restore-version')?.addEventListener('click', restoreSelectedVersion);
  document.querySelector('#branch-from-version')?.addEventListener('click', branchFromSelectedVersion);
  document.querySelector('#preview-merge')?.addEventListener('click', openMergeDialog);

  bindInspectorEvents();
}

function beginClipPointerInteraction(event) {
  if (event.button !== 0) return;
  const sourceElement = event.currentTarget;
  const clipId = sourceElement.dataset.clipId ?? sourceElement.dataset.trimStart ?? sourceElement.dataset.trimEnd;
  const element = sourceElement.closest('.clip-shell');
  if (!clipId || !element) return;
  const found = selectedClipWithTrack()?.clip?.id === clipId
    ? selectedClipWithTrack()
    : (() => {
        for (const track of ui.repository.working.tracks) {
          const clip = track.clips.find((item) => item.id === clipId);
          if (clip) return { track, clip };
        }
        return null;
      })();
  if (!found) return;
  event.preventDefault();
  event.stopPropagation();
  ui.selectedClipId = found.clip.id;
  ui.selectedTrackId = found.track.id;
  const mode = sourceElement.hasAttribute('data-trim-start') ? 'trim-start'
    : sourceElement.hasAttribute('data-trim-end') ? 'trim-end'
      : 'move';
  const drag = {
    clipId: found.clip.id,
    mode,
    startX: event.clientX,
    originalStart: found.clip.start,
    originalEnd: found.clip.start + found.clip.duration,
    minimumStart: Math.max(0, found.clip.start - found.clip.offset),
    targetTrackId: found.track.id,
    candidate: mode === 'trim-end' ? found.clip.start + found.clip.duration : found.clip.start,
    moved: false,
    element,
  };
  ui.drag = drag;
  sourceElement.setPointerCapture?.(event.pointerId);

  const onMove = (moveEvent) => {
    const delta = (moveEvent.clientX - drag.startX) / pixelsPerSecond();
    drag.moved ||= Math.abs(moveEvent.clientX - drag.startX) > 2;
    if (drag.mode === 'move') {
      drag.candidate = snapTime(drag.originalStart + delta, ui.repository.working.bpm, ui.snapSubdivision, ui.snapEnabled);
      const lane = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest('[data-lane]');
      if (lane) drag.targetTrackId = lane.dataset.lane;
      element.style.left = `${drag.candidate * pixelsPerSecond()}px`;
    } else if (drag.mode === 'trim-start') {
      drag.candidate = snapTime(drag.originalStart + delta, ui.repository.working.bpm, ui.snapSubdivision, ui.snapEnabled);
      const clamped = clamp(drag.candidate, drag.minimumStart, drag.originalEnd - 0.01);
      element.style.left = `${clamped * pixelsPerSecond()}px`;
      element.style.width = `${Math.max(18, (drag.originalEnd - clamped) * pixelsPerSecond())}px`;
    } else {
      drag.candidate = snapTime(drag.originalEnd + delta, ui.repository.working.bpm, ui.snapSubdivision, ui.snapEnabled);
      element.style.width = `${Math.max(18, (drag.candidate - drag.originalStart) * pixelsPerSecond())}px`;
    }
  };

  const onUp = async () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    ui.drag = null;
    if (!drag.moved) {
      render();
      return;
    }
    await mutateWorking((project) => {
      const snap = { enabled: ui.snapEnabled, subdivision: ui.snapSubdivision };
      if (drag.mode === 'move') moveClip(project, drag.clipId, drag.targetTrackId, drag.candidate, snap);
      else if (drag.mode === 'trim-start') trimClipStart(project, drag.clipId, drag.candidate, snap);
      else trimClipEnd(project, drag.clipId, drag.candidate, snap);
    });
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp, { once: true });
}

function bindInspectorEvents() {
  const selected = selectedClipWithTrack();
  if (!selected) return;
  const { clip } = selected;
  const asset = ui.repository.working.assets[clip.assetHash];

  document.querySelectorAll('.inspector-grid input').forEach((input) => {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  });

  const saveField = (field, value) => mutateWorking((project) => {
    const current = project.tracks.flatMap((track) => track.clips).find((item) => item.id === clip.id);
    if (!current) throw new Error('Clip no longer exists.');
    current[field] = value;
  });

  document.querySelector('#clip-name-input')?.addEventListener('change', (event) => saveField('name', event.target.value.trim() || 'Audio clip'));
  document.querySelector('#clip-start-input')?.addEventListener('change', (event) => saveField('start', Math.max(0, Number(event.target.value) || 0)));
  document.querySelector('#clip-offset-input')?.addEventListener('change', (event) => mutateWorking((project) => {
    const current = project.tracks.flatMap((track) => track.clips).find((item) => item.id === clip.id);
    const offset = clamp(Number(event.target.value) || 0, 0, Math.max(0, (asset?.duration ?? clip.duration) - 0.01));
    current.offset = offset;
    current.duration = Math.min(current.duration, Math.max(0.01, (asset?.duration ?? current.duration) - offset));
  }));
  document.querySelector('#clip-duration-input')?.addEventListener('change', (event) => {
    const max = Math.max(0.01, (asset?.duration ?? clip.duration) - clip.offset);
    return saveField('duration', clamp(Number(event.target.value) || 0.01, 0.01, max));
  });
  document.querySelector('#clip-gain-input')?.addEventListener('change', (event) => saveField('gain', clamp(Number(event.target.value) || 0, 0, 2)));
  const fadeInInput = document.querySelector('#clip-fade-in-input');
  const fadeOutInput = document.querySelector('#clip-fade-out-input');
  const readFadeValues = () => ({
    fadeIn: Number(fadeInInput?.value) || 0,
    fadeOut: Number(fadeOutInput?.value) || 0,
  });
  const saveFades = ({ fadeIn, fadeOut } = readFadeValues()) => mutateWorking((project) => setClipFades(
    project,
    clip.id,
    fadeIn,
    fadeOut,
  ));
  let fadeTimer = null;
  const queueFadeSave = () => {
    clearTimeout(fadeTimer);
    const values = readFadeValues();
    fadeTimer = setTimeout(() => saveFades(values), 180);
  };
  const flushFadeSave = () => {
    clearTimeout(fadeTimer);
    fadeTimer = null;
    saveFades(readFadeValues());
  };
  fadeInInput?.addEventListener('input', queueFadeSave);
  fadeOutInput?.addEventListener('input', queueFadeSave);
  fadeInInput?.addEventListener('change', flushFadeSave);
  fadeOutInput?.addEventListener('change', flushFadeSave);

  document.querySelector('#duplicate-clip')?.addEventListener('click', () => mutateWorking((project) => {
    const foundTrack = project.tracks.find((track) => track.id === selected.track.id);
    const duplicate = { ...deepClone(clip), id: createId('clip'), start: clip.start + clip.duration + 0.15, name: `${clip.name} copy` };
    foundTrack.clips.push(duplicate);
    ui.selectedClipId = duplicate.id;
  }));

  document.querySelector('#split-clip')?.addEventListener('click', () => mutateWorking((project) => {
    const result = splitClip(project, clip.id, ui.playhead);
    ui.selectedClipId = result.right.id;
  }));

  document.querySelector('#delete-clip')?.addEventListener('click', async () => {
    if (!confirm(`Delete “${clip.name}” from the working timeline? The asset remains available through project history.`)) return;
    await mutateWorking((project) => {
      const foundTrack = project.tracks.find((track) => track.id === selected.track.id);
      foundTrack.clips = foundTrack.clips.filter((item) => item.id !== clip.id);
      ui.selectedClipId = null;
    });
  });
}

function openCommitDialog() {
  commitMessage.value = '';
  commitDialog.showModal();
  requestAnimationFrame(() => commitMessage.focus());
}

commitForm.addEventListener('submit', async (event) => {
  if (savingVersion) {
    event.preventDefault();
    return;
  }
  const submitter = event.submitter;
  if (submitter?.value === 'cancel') return;
  event.preventDefault();
  savingVersion = true;
  commitForm.setAttribute('aria-busy', 'true');
  updateActionButton(commitSubmit, { busy: true, disabled: true });
  updateActionButton(commitCancel, { disabled: true });
  const previous = deepClone(ui.repository);
  try {
    const message = commitMessage.value.trim();
    const commit = createCommit(ui.repository, message);
    ui.selectedCommitId = commit.id;
    await persist();
    resetWorkingHistory();
    commitDialog.close();
    render();
    toast(`Saved version ${shortId(commit.id)}`);
  } catch (error) {
    ui.repository = previous;
    resetWorkingHistory();
    toast(error.message, 'error');
  } finally {
    savingVersion = false;
    commitForm.removeAttribute('aria-busy');
    updateActionButton(commitSubmit, { busy: false, disabled: false });
    updateActionButton(commitCancel, { disabled: false });
  }
});

async function addTrack() {
  await mutateWorking((project) => {
    const track = createTrack(`Track ${project.tracks.length + 1}`);
    project.tracks.push(track);
    ui.selectedTrackId = track.id;
  });
}

fileInput.addEventListener('change', async () => {
  const files = [...fileInput.files];
  fileInput.value = '';
  if (!files.length) return;
  await importAudioFiles(files);
});

stemInput.addEventListener('change', async () => {
  const files = naturalStemSort([...stemInput.files]);
  stemInput.value = '';
  if (!files.length) return;
  await importStemFiles(files);
});

async function prepareAudioFiles(files) {
  const prepared = [];
  for (const file of files) {
    const [hash, analysis] = await Promise.all([sha256File(file), audio.analyzeFile(file)]);
    await putAssetBlob(hash, file);
    prepared.push({ file, hash, analysis });
  }
  return prepared;
}

async function importAudioFiles(files, options = {}) {
  const target = options.target ?? selectedTrack() ?? ui.repository.working.tracks[0];
  if (!target) throw new Error('Create a track before importing audio.');

  const overlay = document.createElement('div');
  overlay.className = 'loading-overlay';
  overlay.innerHTML = `<div class="loading-box">Importing ${files.length} audio file${files.length === 1 ? '' : 's'}…</div>`;
  document.body.append(overlay);

  try {
    const prepared = await prepareAudioFiles(files);
    let cursor = options.startAt ?? target.clips.reduce((max, clip) => Math.max(max, clip.start + clip.duration), 0);
    const imported = await mutateWorking((project) => {
      const currentTarget = project.tracks.find((track) => track.id === target.id);
      if (!currentTarget) throw new Error('The target track no longer exists.');
      for (const { file, hash, analysis } of prepared) {
        project.assets[hash] = {
          hash, name: file.name, type: file.type || 'audio/unknown', size: file.size,
          duration: analysis.duration, peaks: analysis.peaks,
        };
        const clip = {
          id: createId('clip'), assetHash: hash, name: file.name.replace(/\.[^.]+$/, ''),
          start: cursor, offset: 0, duration: analysis.duration, gain: 1, fadeIn: 0, fadeOut: 0,
        };
        currentTarget.clips.push(clip);
        ui.selectedTrackId = currentTarget.id;
        ui.selectedClipId = clip.id;
        cursor += analysis.duration + 0.15;
      }
    }, { render: false });
    if (!imported) return;
    render();
    toast(`Imported ${files.length} audio file${files.length === 1 ? '' : 's'} into ${target.name}`);
  } catch (error) {
    console.error(error);
    toast(`Audio import failed: ${error.message}`, 'error');
    throw error;
  } finally {
    overlay.remove();
  }
}

async function importStemFiles(files) {
  if (importingStems) return;
  importingStems = true;
  let overlay;
  try {
    const imported = await runStemImport({
      files,
      getRepository: () => ui.repository,
      prepare: (chosenFiles) => {
        overlay = document.createElement('div');
        overlay.className = 'loading-overlay';
        overlay.innerHTML = `<div class="loading-box">Preparing ${files.length} aligned stem${files.length === 1 ? '' : 's'}…</div>`;
        document.body.append(overlay);
        return prepareAudioFiles(chosenFiles);
      },
      apply: (prepared, plan, choice) => mutateWorking(() => {
        const selected = applyStemImport(ui.repository, prepared, plan, choice);
        ui.selectedTrackId = selected.trackId;
        ui.selectedClipId = selected.clipId;
      }, { render: false }),
    });
    if (!imported) return;
    render();
    toast(`Imported ${files.length} naturally ordered stems on separate tracks at 0:00.`);
  } catch (error) {
    console.error(error);
    toast(`Stem import failed: ${error.message}`, 'error');
  } finally {
    importingStems = false;
    overlay?.remove();
  }
}

async function toggleRecording() {
  if (ui.recording) {
    ui.recorder?.stop();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) {
    toast('This browser does not provide microphone recording through MediaRecorder.', 'error');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    ui.recorder = recorder;
    ui.recordingStream = stream;
    ui.recordingChunks = [];
    ui.recording = true;
    recorder.addEventListener('dataavailable', (event) => {
      if (event.data?.size) ui.recordingChunks.push(event.data);
    });
    recorder.addEventListener('stop', async () => {
      const type = recorder.mimeType || 'audio/webm';
      const blob = new Blob(ui.recordingChunks, { type });
      const extension = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
      const file = new File([blob], `Recording ${new Date().toISOString().replaceAll(':', '-').slice(0, 19)}.${extension}`, { type });
      ui.recordingStream?.getTracks().forEach((track) => track.stop());
      ui.recordingStream = null;
      ui.recorder = null;
      ui.recordingChunks = [];
      ui.recording = false;
      render();
      if (file.size > 0) {
        try {
          await importAudioFiles([file], { startAt: ui.playhead });
        } catch {
          // importAudioFiles already reports the failure.
        }
      }
    }, { once: true });
    recorder.start(250);
    render();
    toast('Recording started. Press Stop recording when finished.');
  } catch (error) {
    ui.recording = false;
    ui.recordingStream?.getTracks().forEach((track) => track.stop());
    ui.recordingStream = null;
    ui.recorder = null;
    render();
    toast(microphoneErrorMessage(error), 'error');
  }
}

projectFileInput.addEventListener('change', async () => {
  const file = projectFileInput.files?.[0];
  projectFileInput.value = '';
  if (!file) return;
  if (isDirty(ui.repository) && !confirm('Opening another project will replace the current uncommitted working state. Continue?')) return;
  const overlay = document.createElement('div');
  overlay.className = 'loading-overlay';
  overlay.innerHTML = '<div class="loading-box">Restoring project and audio assets…</div>';
  document.body.append(overlay);
  try {
    audio.stop();
    const result = await importPortableRepository(await file.text());
    ui.repository = result.repository;
    ui.playhead = 0;
    ui.selectedTrackId = ui.repository.working.tracks[0]?.id ?? null;
    ui.selectedClipId = null;
    ui.selectedCommitId = ui.repository.branches[ui.repository.head] ?? null;
    resetWorkingHistory();
    render();
    toast(result.missingAssets.length ? `Project opened with ${result.missingAssets.length} missing asset(s).` : 'Project and audio assets restored.');
  } catch (error) {
    console.error(error);
    toast(`Project restore failed: ${error.message}`, 'error');
  } finally {
    overlay.remove();
  }
});

async function togglePlayback() {
  const epoch = ++transportEpoch;
  if (audio.isPlaying || ui.seekPending) {
    if (audio.isPlaying) ui.playhead = audio.currentTime();
    audio.stop();
    ui.seekPending = false;
    stopPlayAnimation();
    render();
    return;
  }
  ui.seekPending = true;
  try {
    const result = await audio.play(ui.repository.working, ui.playhead, () => {
      if (epoch !== transportEpoch) return;
      ui.seekPending = false;
      stopPlayAnimation();
      render();
    });
    if (epoch !== transportEpoch || result.cancelled) return;
    ui.seekPending = false;
    if (result.missingAssets.length) toast(`${result.missingAssets.length} reachable audio source(s) are unavailable.`, 'error');
    startPlayAnimation();
    render();
  } catch (error) {
    if (epoch !== transportEpoch) return;
    ui.seekPending = false;
    console.error(error);
    toast(`Playback failed: ${error.message}`, 'error');
  }
}

// Seeking during playback must relocate the scheduled audio, not just the line.
// Request generations reject asynchronous stale seeks, pauses, and stops.
async function seekPlayback(position) {
  const resume = audio.isPlaying || ui.seekPending;
  const epoch = ++transportEpoch;
  ui.playhead = Math.max(0, Number(position) || 0);
  if (!resume) {
    updatePlayheadUi();
    return;
  }
  ui.seekPending = true;
  stopPlayAnimation();
  audio.stop();
  updatePlayheadUi();
  try {
    const result = await audio.play(ui.repository.working, ui.playhead, () => {
      if (epoch !== transportEpoch) return;
      ui.seekPending = false;
      stopPlayAnimation();
      render();
    });
    if (epoch !== transportEpoch || result.cancelled) return;
    ui.seekPending = false;
    if (result.missingAssets.length) toast(`${result.missingAssets.length} reachable audio source(s) are unavailable.`, 'error');
    startPlayAnimation();
    render();
  } catch (error) {
    if (epoch !== transportEpoch) return;
    ui.seekPending = false;
    console.error(error);
    toast(`Seek failed: ${error.message}`, 'error');
    render();
  }
}

function stopPlayback() {
  ++transportEpoch;
  ui.seekPending = false;
  audio.stop();
  stopPlayAnimation();
  ui.playhead = 0;
  render();
}

function startPlayAnimation() {
  stopPlayAnimation();
  const tick = () => {
    if (!audio.isPlaying) return;
    ui.playhead = audio.currentTime();
    updatePlayheadUi();
    ui.playAnimation = requestAnimationFrame(tick);
  };
  ui.playAnimation = requestAnimationFrame(tick);
}

function stopPlayAnimation() {
  if (ui.playAnimation) cancelAnimationFrame(ui.playAnimation);
  ui.playAnimation = null;
}

function updatePlayheadUi() {
  const playhead = document.querySelector('#playhead');
  const time = document.querySelector('#transport-time');
  if (playhead) playhead.style.left = `calc(var(--track-label-width) + ${ui.playhead * pixelsPerSecond()}px)`;
  if (time) time.textContent = formatTime(ui.playhead);
  const ruler = document.querySelector('#ruler');
  if (ruler) {
    ruler.setAttribute('aria-valuenow', ui.playhead.toFixed(2));
    ruler.setAttribute('aria-valuetext', formatTime(ui.playhead));
  }
  // Ruler and lane seeks do not always rerender. Refresh Split eligibility
  // immediately, including when playback is stopped.
  const splitButton = document.querySelector('#split-clip');
  const canSplit = canSplitAtPlayhead(selectedClipWithTrack()?.clip, ui.playhead);
  if (splitButton && splitButton.disabled === canSplit) {
    updateActionButton(splitButton, { disabled: !canSplit });
  }
  const timeline = document.querySelector('#timeline-scroll');
  if (timeline && ui.followPlayhead && (audio.isPlaying || ui.seekPending)) {
    const labelWidth = timeline.querySelector('.ruler-label')?.getBoundingClientRect().width || 0;
    const target = centeredTimelineScrollLeft(ui.playhead * pixelsPerSecond(),
      timeline.clientWidth, labelWidth, timeline.scrollWidth);
    ui.programmaticScrollLeft = target;
    timeline.scrollLeft = target;
  }
}

async function restoreSelectedVersion() {
  const id = ui.selectedCommitId;
  if (!id) return;
  if (isDirty(ui.repository) && !confirm('Restoring will replace the current uncommitted working timeline. Continue?')) return;
  const previous = deepClone(ui.repository);
  ++transportEpoch;
  ui.seekPending = false;
  audio.stop();
  stopPlayAnimation();
  try {
    restoreCommitToWorking(ui.repository, id);
    ui.playhead = 0;
    ui.selectedClipId = null;
    await persist();
    resetWorkingHistory();
    render();
    toast('Selected version restored to the working tree. Save a new version to make it the variation tip.');
  } catch (error) {
    ui.repository = previous;
    resetWorkingHistory();
    render();
    toast(`Restore failed; the prior working state was restored: ${error.message}`, 'error');
  }
}

async function branchFromSelectedVersion() {
  const id = ui.selectedCommitId;
  if (!id) return;
  if (isDirty(ui.repository) && !confirm('Switching to a historical variation will replace current uncommitted changes with the selected version. Continue?')) return;
  const proposed = await requestVariationName({
    title: 'Create variation from selected version',
    description: 'Create a variation from this historical version without moving any existing variation tip.',
    initial: 'version-experiment',
  });
  if (!proposed) return;
  const previous = deepClone(ui.repository);
  ++transportEpoch;
  ui.seekPending = false;
  audio.stop();
  stopPlayAnimation();
  try {
    createBranch(ui.repository, proposed, id);
    checkoutBranch(ui.repository, proposed.trim());
    ui.selectedCommitId = id;
    ui.selectedClipId = null;
    ui.selectedTrackId = ui.repository.working.tracks[0]?.id ?? null;
    await persist();
    resetWorkingHistory();
    render();
    toast(`Created variation ${proposed.trim()} from ${shortId(id)}`);
  } catch (error) {
    ui.repository = previous;
    resetWorkingHistory();
    toast(error.message, 'error');
  }
}

function conflictLabel(conflict) {
  if (conflict.path.startsWith('field:')) return `Project ${conflict.path.slice(6)}`;
  const currentName = conflict.current?.name;
  const incomingName = conflict.incoming?.name;
  return `Track: ${currentName || incomingName || conflict.path.slice(6)}`;
}

function openMergeDialog() {
  const branch = document.querySelector('#merge-branch')?.value;
  if (!branch) return;
  if (isDirty(ui.repository)) {
    toast('Save or discard working changes before merging variations.', 'error');
    return;
  }
  try {
    ui.mergePreview = previewMerge(ui.repository, branch);
    const preview = ui.mergePreview;
    mergeContent.innerHTML = `
      <h2 id="legacy-merge-title">Merge ${escapeHtml(preview.incomingBranch)} into ${escapeHtml(preview.currentBranch)}</h2>
      <p>Base ${shortId(preview.baseId)} · current ${shortId(preview.currentTip)} · incoming ${shortId(preview.incomingTip)}.</p>
      ${preview.conflicts.length ? `
        <p>${preview.conflicts.length} overlapping change${preview.conflicts.length === 1 ? '' : 's'} need a decision. Unrelated changes are already merged automatically.</p>
        <div class="conflict-list">
          ${preview.conflicts.map((conflict, index) => `
            <div class="conflict">
              <div class="conflict-title">${escapeHtml(conflictLabel(conflict))}</div>
              <div class="conflict-options">
                <label><input type="radio" name="resolution-${index}" value="current" checked /> Keep ${escapeHtml(preview.currentBranch)}</label>
                <label><input type="radio" name="resolution-${index}" value="incoming" /> Take ${escapeHtml(preview.incomingBranch)}</label>
              </div>
            </div>`).join('')}
        </div>` : '<p>No conflicts detected. The variation changes can be merged automatically.</p>'}
      <div class="dialog-actions">
        ${renderActionButton('cancel-dialog', { className: 'button ghost', type: 'submit', value: 'cancel' })}
        ${renderActionButton('create-merge-version', { id: 'merge-submit', className: 'button primary' })}
      </div>`;
    mergeDialog.setAttribute('aria-labelledby', 'legacy-merge-title');
    mergeDialog.showModal();
    mergeContent.querySelector('#merge-submit').addEventListener('click', finishMerge);
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function finishMerge() {
  const preview = ui.mergePreview;
  if (!preview) return;
  const resolutions = {};
  preview.conflicts.forEach((conflict, index) => {
    resolutions[conflict.path] = mergeContent.querySelector(`input[name="resolution-${index}"]:checked`)?.value || 'current';
  });
  const previous = deepClone(ui.repository);
  try {
    const finalState = applyMergeResolutions(preview, resolutions);
    ui.repository.working = finalState;
    const commit = commitMerge(ui.repository, preview, resolutions);
    ui.selectedCommitId = commit.id;
    ui.mergePreview = null;
    await persist();
    resetWorkingHistory();
    mergeDialog.close();
    render();
    toast(`Merged ${preview.incomingBranch} into ${preview.currentBranch}`);
  } catch (error) {
    ui.repository = previous;
    resetWorkingHistory();
    toast(error.message, 'error');
  }
}

async function exportProject() {
  const overlay = document.createElement('div');
  overlay.className = 'loading-overlay';
  overlay.innerHTML = '<div class="loading-box">Packaging repository history and audio assets…</div>';
  document.body.append(overlay);
  try {
    const payload = await exportPortableRepository(ui.repository);
    const manifest = JSON.parse(payload);
    if (manifest.missingAssets.length) {
      throw new Error(`Portable backup aborted because ${manifest.missingAssets.length} historically reachable source(s) are missing.`);
    }
    const blob = new Blob([payload], { type: 'application/json' });
    const link = document.createElement('a');
    const slug = ui.repository.working.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
    link.href = URL.createObjectURL(blob);
    link.download = `${slug}.vcmusic.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 500);
    toast('Portable backup created with working state, history, and every reachable audio source.');
  } catch (error) {
    console.error(error);
    toast(`Project backup failed: ${error.message}`, 'error');
  } finally {
    overlay.remove();
  }
}

function drawWaveforms() {
  const clips = new Map(ui.repository.working.tracks.flatMap((track) =>
    track.clips.map((clip) => [clip.id, clip])));
  for (const canvas of document.querySelectorAll('[data-waveform]')) {
    const hash = canvas.dataset.waveform;
    const clipId = canvas.closest('[data-clip-shell]')?.dataset.clipShell;
    const clip = clips.get(clipId);
    const asset = ui.repository.working.assets[hash];
    if (!clip || !asset) continue;

    const paint = (summary) => {
      if (!canvas.isConnected || canvas.dataset.waveform !== hash) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);
      const bands = summary ? sampleClipEnvelope(summary, clip.offset, clip.duration, width) : null;
      const channelCount = bands?.channels.length || 1;
      const channelHeight = height / channelCount;
      const legacyPeaks = Array.isArray(asset.peaks) ? asset.peaks : [];
      const sourceDuration = Number(asset.duration) || clip.duration;
      ctx.strokeStyle = 'rgba(239, 247, 255, 0.9)';
      ctx.lineWidth = 1;
      for (let channel = 0; channel < channelCount; channel += 1) {
        ctx.beginPath();
        const center = (channel + 0.5) * channelHeight;
        const amplitude = channelHeight * 0.44;
        for (let x = 0; x < width; x += 1) {
          let low;
          let high;
          if (bands) {
            low = bands.channels[channel].min[x];
            high = bands.channels[channel].max[x];
          } else {
            // Crop the old 96-peak placeholder to the selected source window.
            const time = clip.offset + clip.duration * x / width;
            const index = Math.max(0, Math.min(legacyPeaks.length - 1,
              Math.floor(time / sourceDuration * legacyPeaks.length)));
            const peak = Math.max(0, Math.min(1, Number(legacyPeaks[index]) || 0));
            low = -peak;
            high = peak;
          }
          ctx.moveTo(x + 0.5, center - high * amplitude);
          ctx.lineTo(x + 0.5, center - low * amplitude);
        }
        ctx.stroke();
      }
    };

    paint(null);
    if (!waveformSummaryCache.has(hash)) {
      const loading = (async () => {
        const blob = await getAssetBlob(hash);
        if (!blob) return null;
        return summarizeAudioBuffer(await audio.decodeBlob(hash, blob));
      })().catch(() => null);
      waveformSummaryCache.set(hash, loading);
    }
    void waveformSummaryCache.get(hash).then((summary) => {
      if (summary) paint(summary);
    });
  }
}

function handleClipKeyboardShortcut(event) {
  if (!ui.selectedClipId) return false;
  const found = selectedClipWithTrack();
  if (!found) return false;
  if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault();
    const baseStep = snapStepSeconds(ui.repository.working.bpm, ui.snapSubdivision);
    const step = event.shiftKey ? baseStep * 4 : baseStep;
    const direction = event.key === 'ArrowLeft' ? -1 : 1;
    mutateWorking((project) => moveClip(
      project,
      found.clip.id,
      found.track.id,
      Math.max(0, found.clip.start + direction * step),
      { enabled: ui.snapEnabled, subdivision: ui.snapSubdivision },
    ));
    return true;
  }
  if (event.key === 'Delete' && !event.repeat) {
    event.preventDefault();
    if (!confirm(`Delete “${found.clip.name}” from the working timeline? The asset remains available through project history.`)) return true;
    mutateWorking((project) => {
      const track = project.tracks.find((item) => item.id === found.track.id);
      track.clips = track.clips.filter((clip) => clip.id !== found.clip.id);
      ui.selectedClipId = null;
    });
    return true;
  }
  if (event.key.toLowerCase() === 's' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    mutateWorking((project) => {
      const result = splitClip(project, ui.selectedClipId, ui.playhead);
      ui.selectedClipId = result.right.id;
    });
    return true;
  }
  return false;
}

document.addEventListener('keydown', (event) => {
  if (shouldHandleSaveShortcut(event)) {
    event.preventDefault();
    openCommitDialog();
    return;
  }
  if (shouldHandleUndoShortcut(event)) {
    event.preventDefault();
    if (event.key.toLowerCase() === 'y' || event.shiftKey) redoWorking();
    else undoWorking();
    return;
  }
  if (!shouldHandleUnmodifiedEditorShortcut(event)) return;
  if (event.code === 'Space') {
    event.preventDefault();
    togglePlayback();
    return;
  }
  handleClipKeyboardShortcut(event);
});

async function init() {
  appRoot.innerHTML = '<div class="loading-overlay"><div class="loading-box">Opening local music repository…</div></div>';
  try {
    ui.repository = await loadRepository();
    if (!ui.repository) {
      ui.repository = createRepository('Untitled Song');
      const initial = createCommit(ui.repository, 'Initial project');
      ui.selectedCommitId = initial.id;
      await persist();
    }
    resetWorkingHistory();
    ensureSelection();
    render();
  } catch (error) {
    console.error(error);
    appRoot.innerHTML = `<div class="loading-overlay"><div class="loading-box">Could not open local repository: ${escapeHtml(error.message)}</div></div>`;
  }
}

init();
