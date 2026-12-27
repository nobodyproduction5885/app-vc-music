import { buildMixdownPlan, renderProjectToWav } from '../audio/offlineMixdown.js';
import { decodeDeterministicPcmSources } from '../audio/deterministicPcmSourceDecoder.js';
import {
  buildVersionGraph,
  commitGranularBranchMerge,
  commitVersionTransfer,
  compareSavedVersions,
  createReleaseTag,
  deleteReleaseTag,
  previewGranularBranchMerge,
  previewVersionTransfer,
} from '../domain/versionOperations.js';
import { getAssetBlob, loadRepository, saveRepository } from '../storage/indexedDb.js';
import { resolveAction } from './actionCatalog.js';
import { configureActionButton, createActionButton, renderActionButton } from './iconControls.js';
import { initTooltipController } from './tooltipController.js';
import { replaceLegacyMergeButton } from './versionLabControls.js';

const LAB_ID = 'version-lab-dialog';
const OPERATION_ID = 'version-lab-operation-dialog';
const EXPORT_ID = 'version-lab-export-dialog';
const TOAST_ID = 'version-lab-toast-region';

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function shortId(id) {
  return String(id || '').replace(/^commit_/, '').slice(0, 8) || '—';
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown date' : date.toLocaleString();
}

function slug(value) {
  return String(value || 'mixdown')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'mixdown';
}

function toast(message, type = '') {
  let region = document.querySelector(`#${TOAST_ID}`);
  if (!region) {
    region = document.createElement('div');
    region.id = TOAST_ID;
    region.className = 'version-lab-toast-region';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    region.setAttribute('aria-atomic', 'true');
    document.body.append(region);
  }
  const item = document.createElement('div');
  item.className = `version-lab-toast ${type}`.trim();
  item.textContent = message;
  region.append(item);
  setTimeout(() => item.remove(), 5000);
}

function setButtonPending(button, pending) {
  if (!button) return;
  button.disabled = pending;
  if (pending) {
    button.setAttribute('aria-disabled', 'true');
    button.setAttribute('aria-busy', 'true');
  } else {
    button.removeAttribute('aria-disabled');
    button.removeAttribute('aria-busy');
  }
}

function ensureDialog(id, className = '') {
  let element = document.querySelector(`#${id}`);
  if (!element) {
    element = document.createElement('dialog');
    element.id = id;
    element.className = `version-lab-dialog ${className}`.trim();
    document.body.append(element);
  }
  return element;
}

function reloadAfterMutation(message) {
  toast(`${message} Reloading the workspace…`);
  setTimeout(() => location.reload(), 120);
}

async function loadSameRepository(repositoryId) {
  const repository = await loadRepository();
  if (!repository || repository.id !== repositoryId) {
    throw new Error('The open repository changed. Reload and try again.');
  }
  return repository;
}

function orderedCommits(repository) {
  return Object.values(repository.commits || {})
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
}

function commitOptions(repository, selectedId) {
  return orderedCommits(repository)
    .map((commit) => `<option value="${escapeHtml(commit.id)}" ${commit.id === selectedId ? 'selected' : ''}>${escapeHtml(commit.message)} · ${shortId(commit.id)}</option>`)
    .join('');
}

function projectForSource(repository, source) {
  if (source === 'working') return repository.working;
  const commit = repository.commits[source];
  if (!commit) throw new Error('Selected saved version no longer exists.');
  return commit.snapshot;
}

function graphMarkup(repository) {
  const graph = buildVersionGraph(repository);
  if (!graph.nodes.length) return '<p class="empty-note">No saved versions yet.</p>';
  const laneWidth = 155;
  const rowHeight = 72;
  const margin = 30;
  const width = Math.max(560, graph.laneCount * laneWidth + margin * 2);
  const height = Math.max(180, graph.nodes.length * rowHeight + margin * 2);
  const point = (lane, row) => ({ x: margin + lane * laneWidth + 12, y: margin + row * rowHeight + 18 });

  const edges = graph.edges.map((edge) => {
    const from = point(edge.fromLane, edge.fromRow);
    const to = point(edge.toLane, edge.toRow);
    const middle = (from.y + to.y) / 2;
    const parentLabel = edge.parentIndex === 0 ? '1st parent' : '2nd parent';
    return `<g class="graph-edge parent-${edge.parentIndex}" aria-label="${parentLabel}">
      <path d="M ${from.x} ${from.y} C ${from.x} ${middle}, ${to.x} ${middle}, ${to.x} ${to.y}" />
      <text class="graph-edge-label" x="${(from.x + to.x) / 2 + 4}" y="${middle - 4}">${parentLabel}</text>
    </g>`;
  }).join('');

  const nodes = graph.nodes.map((node) => {
    const location = point(node.lane, node.row);
    const badges = [
      ...node.branches.map((name) => `<span class="graph-badge branch">${escapeHtml(name)}</span>`),
      ...node.releases.map((name) => `<span class="graph-badge release">${escapeHtml(name)}</span>`),
    ].join('');
    return `<g class="graph-node" data-action-id="select-graph-version" data-graph-commit="${escapeHtml(node.id)}" transform="translate(${location.x},${location.y})" tabindex="0" role="button" aria-pressed="false" aria-label="Select ${escapeHtml(node.message)}">
      <circle r="8"></circle>
      <foreignObject x="16" y="-17" width="132" height="62">
        <div xmlns="http://www.w3.org/1999/xhtml" class="graph-label">
          <strong>${escapeHtml(node.message)}</strong>
          <span>${shortId(node.id)}</span>
          <span class="graph-badges">${badges}</span>
        </div>
      </foreignObject>
    </g>`;
  }).join('');

  return `<div class="version-graph-scroll"><svg class="version-graph" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="group" aria-label="Saved version graph"><g class="graph-edges">${edges}</g>${nodes}</svg></div>`;
}

function compareInto(repository, beforeId, afterId, target) {
  try {
    const changes = compareSavedVersions(repository, beforeId, afterId);
    target.innerHTML = changes.map((change) => `<div class="change-row"><span>${escapeHtml(change.type)}</span>${escapeHtml(change.label)}</div>`).join('');
  } catch (error) {
    target.innerHTML = `<p class="error-text">${escapeHtml(error.message)}</p>`;
  }
}

async function openVersionLab() {
  const repository = await loadRepository();
  if (!repository) throw new Error('No local music repository is open.');
  const commits = orderedCommits(repository);
  const currentTip = repository.branches[repository.head];
  const afterId = currentTip || commits[0]?.id || '';
  const beforeId = repository.commits[afterId]?.parents?.[0] || commits[1]?.id || afterId;
  const hasCommits = commits.length > 0;
  const dialog = ensureDialog(LAB_ID);
  dialog.setAttribute('aria-labelledby', 'version-lab-title');
  dialog.setAttribute('aria-describedby', 'version-lab-description');

  dialog.innerHTML = `<form method="dialog" class="version-lab-shell">
    <header class="version-lab-header">
      <div><h2 id="version-lab-title">Version Lab</h2><p id="version-lab-description">Compare, tag, transfer, revert, and inspect the project graph.</p></div>
      ${renderActionButton('close-dialog', { className: 'button ghost', type: 'submit', value: 'close' })}
    </header>
    <div class="version-lab-grid">
      <section class="version-lab-panel compare-panel">
        <h3>Compare saved versions</h3>
        <div class="version-lab-fields">
          <label>Before<select id="vl-before" ${hasCommits ? '' : 'disabled'}>${commitOptions(repository, beforeId)}</select></label>
          <label>After<select id="vl-after" ${hasCommits ? '' : 'disabled'}>${commitOptions(repository, afterId)}</select></label>
        </div>
        ${renderActionButton('compare-saved-versions', { className: 'button', disabled: !hasCommits, id: 'vl-compare' })}
        <div id="vl-compare-results" class="version-lab-results" role="status" aria-live="polite" aria-atomic="true"></div>
      </section>
      <section class="version-lab-panel release-panel">
        <h3>Local release tags</h3>
        <label>Saved version<select id="vl-release-commit" ${hasCommits ? '' : 'disabled'}>${commitOptions(repository, afterId)}</select></label>
        <label>Name<input id="vl-release-name" maxlength="120" placeholder="Original release" ${hasCommits ? '' : 'disabled'} /></label>
        <label>Notes<textarea id="vl-release-notes" maxlength="2000" placeholder="Optional local release notes" ${hasCommits ? '' : 'disabled'}></textarea></label>
        ${renderActionButton('tag-release', { className: 'button', disabled: !hasCommits, id: 'vl-create-release' })}
        <div class="release-list">${releaseListMarkup(repository)}</div>
      </section>
      <section class="version-lab-panel transfer-panel">
        <h3>Selective transfer and revert</h3>
        <p>Apply the musical change introduced by one saved version, or apply its inverse as a new saved version.</p>
        <label>Source saved version<select id="vl-transfer-commit" ${hasCommits ? '' : 'disabled'}>${commitOptions(repository, afterId)}</select></label>
        <div class="version-lab-actions">
          ${renderActionButton('apply-saved-version-changes', { className: 'button', disabled: !hasCommits, id: 'vl-apply' })}
          ${renderActionButton('revert-saved-version', { className: 'button ghost', disabled: !hasCommits, id: 'vl-revert' })}
        </div>
        <p class="empty-note">These operations require a clean working tree and reject stale previews.</p>
      </section>
      <section class="version-lab-panel graph-panel"><h3>Variation and version graph</h3>${graphMarkup(repository)}</section>
    </div>
  </form>`;

  bindVersionLab(dialog, repository);
  dialog.showModal();
  if (hasCommits) compareInto(repository, beforeId, afterId, dialog.querySelector('#vl-compare-results'));
}

function releaseListMarkup(repository) {
  const releases = Object.values(repository.releases || {})
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
  if (!releases.length) return '<p class="empty-note">No release tags yet.</p>';
  return releases.map((release) => `<div class="release-row">
    <div><strong>${escapeHtml(release.name)}</strong><span>${shortId(release.commitId)} · ${escapeHtml(formatDate(release.createdAt))}</span>${release.notes ? `<p>${escapeHtml(release.notes)}</p>` : ''}</div>
    ${renderActionButton('delete-release', {
      attributes: { 'data-delete-release': release.id },
      className: 'button compact danger ghost',
      context: { releaseName: release.name },
      size: 'compact',
    })}
  </div>`).join('');
}

function bindVersionLab(dialog, repository) {
  dialog.querySelector('#vl-compare')?.addEventListener('click', () => compareInto(
    repository,
    dialog.querySelector('#vl-before').value,
    dialog.querySelector('#vl-after').value,
    dialog.querySelector('#vl-compare-results'),
  ));

  const chooseGraphCommit = (node) => {
    const commitId = node.dataset.graphCommit;
    const commit = repository.commits[commitId];
    if (!commit) return;
    dialog.querySelector('#vl-after').value = commitId;
    dialog.querySelector('#vl-before').value = commit.parents[0] || commitId;
    dialog.querySelectorAll('[data-graph-commit]').forEach((item) => {
      const selected = item === node;
      item.classList.toggle('selected', selected);
      item.setAttribute('aria-pressed', String(selected));
    });
    compareInto(repository, dialog.querySelector('#vl-before').value, commitId, dialog.querySelector('#vl-compare-results'));
  };
  dialog.querySelectorAll('[data-graph-commit]').forEach((node) => {
    node.addEventListener('click', () => chooseGraphCommit(node));
    node.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        chooseGraphCommit(node);
      }
    });
  });

  dialog.querySelector('#vl-create-release')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    setButtonPending(button, true);
    try {
      const latest = await loadSameRepository(repository.id);
      createReleaseTag(latest, {
        commitId: dialog.querySelector('#vl-release-commit').value,
        name: dialog.querySelector('#vl-release-name').value,
        notes: dialog.querySelector('#vl-release-notes').value,
      });
      await saveRepository(latest);
      dialog.close();
      reloadAfterMutation('Local release tag created.');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      setButtonPending(button, false);
    }
  });

  dialog.querySelectorAll('[data-delete-release]').forEach((button) => button.addEventListener('click', async () => {
    const release = repository.releases[button.dataset.deleteRelease];
    if (!release || !confirm(`Delete local release tag “${release.name}”? Saved history is not deleted.`)) return;
    setButtonPending(button, true);
    try {
      const latest = await loadSameRepository(repository.id);
      deleteReleaseTag(latest, button.dataset.deleteRelease);
      await saveRepository(latest);
      dialog.close();
      reloadAfterMutation('Local release tag deleted.');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      setButtonPending(button, false);
    }
  }));

  dialog.querySelector('#vl-apply')?.addEventListener('click', () => openTransfer('apply', dialog.querySelector('#vl-transfer-commit').value));
  dialog.querySelector('#vl-revert')?.addEventListener('click', () => openTransfer('revert', dialog.querySelector('#vl-transfer-commit').value));
}

function conflictValue(value) {
  if (value === null || value === undefined) return 'Removed';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

async function openOperationDialog({ preview, title, commit }) {
  const dialog = ensureDialog(OPERATION_ID, 'conflict-dialog');
  dialog.setAttribute('aria-labelledby', 'version-lab-operation-title');
  dialog.setAttribute('aria-describedby', 'version-lab-operation-description');
  dialog.innerHTML = `<form method="dialog" class="version-lab-shell conflict-shell">
    <header class="version-lab-header">
      <div><h2 id="version-lab-operation-title">${escapeHtml(title)}</h2><p id="version-lab-operation-description">${preview.conflicts.length ? `${preview.conflicts.length} overlapping semantic change(s) need a decision.` : 'No conflicts were found.'}</p></div>
      ${renderActionButton('close-dialog', { className: 'button ghost', type: 'submit', value: 'cancel' })}
    </header>
    <div class="conflict-list">${preview.conflicts.map((conflict, index) => `<fieldset class="conflict-card">
      <legend>${escapeHtml(conflict.label)}</legend>
      <label><input type="radio" name="vl-conflict-${index}" value="current" data-action-id="choose-current-conflict-resolution" checked /> Keep current <code>${escapeHtml(conflictValue(conflict.current))}</code></label>
      <label><input type="radio" name="vl-conflict-${index}" value="incoming" data-action-id="choose-incoming-conflict-resolution" /> Take incoming <code>${escapeHtml(conflictValue(conflict.incoming))}</code></label>
    </fieldset>`).join('') || '<p class="empty-note">The operation can be committed deterministically.</p>'}</div>
    <label>Version message<input id="vl-operation-message" maxlength="120" placeholder="${escapeHtml(title)}" /></label>
    <div class="dialog-actions">
      ${renderActionButton('cancel-dialog', { className: 'button ghost', type: 'submit', value: 'cancel' })}
      ${renderActionButton('create-operation-version', { className: 'button primary', id: 'vl-commit-operation' })}
    </div>
  </form>`;

  dialog.querySelector('#vl-commit-operation').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const resolutions = {};
    preview.conflicts.forEach((conflict, index) => {
      resolutions[conflict.path] = dialog.querySelector(`input[name="vl-conflict-${index}"]:checked`)?.value || 'current';
    });
    setButtonPending(button, true);
    try {
      await commit(resolutions, dialog.querySelector('#vl-operation-message').value.trim());
      dialog.close();
      document.querySelector(`#${LAB_ID}`)?.close();
      reloadAfterMutation('Saved version created.');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      setButtonPending(button, false);
    }
  });
  dialog.showModal();
}

async function openTransfer(direction, commitId) {
  try {
    const repository = await loadRepository();
    const preview = previewVersionTransfer(repository, commitId, direction);
    await openOperationDialog({
      preview,
      title: direction === 'revert' ? 'Revert saved version' : 'Apply saved-version changes',
      commit: async (resolutions, message) => {
        const latest = await loadSameRepository(repository.id);
        commitVersionTransfer(latest, preview, resolutions, message || undefined);
        await saveRepository(latest);
      },
    });
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function openGranularMerge() {
  try {
    const incoming = document.querySelector('#merge-branch')?.value;
    if (!incoming) return;
    const repository = await loadRepository();
    const preview = previewGranularBranchMerge(repository, incoming);
    await openOperationDialog({
      preview,
      title: `Merge ${incoming} into ${repository.head}`,
      commit: async (resolutions, message) => {
        const latest = await loadSameRepository(repository.id);
        commitGranularBranchMerge(latest, preview, resolutions, message || undefined);
        await saveRepository(latest);
      },
    });
  } catch (error) {
    toast(error.message, 'error');
  }
}

function activeSourceHashes(project, options) {
  return [...new Set(buildMixdownPlan(project, options).items.map((item) => item.assetHash))];
}

async function decodeSources(project, options) {
  const hashes = activeSourceHashes(project, options);
  return decodeDeterministicPcmSources(hashes, getAssetBlob);
}

async function openExportDialog() {
  const repository = await loadRepository();
  if (!repository) throw new Error('No local music repository is open.');
  const dialog = ensureDialog(EXPORT_ID, 'export-dialog');
  const currentTip = repository.branches[repository.head];
  dialog.setAttribute('aria-labelledby', 'version-lab-export-title');
  dialog.setAttribute('aria-describedby', 'version-lab-export-description');
  dialog.innerHTML = `<form method="dialog" class="version-lab-shell export-shell">
    <header class="version-lab-header">
      <div><h2 id="version-lab-export-title">Export stereo WAV</h2><p id="version-lab-export-description">Render locally without uploading source audio.</p></div>
      ${renderActionButton('close-dialog', { className: 'button ghost', type: 'submit', value: 'cancel' })}
    </header>
    <label>Project state<select id="vl-export-source"><option value="working">Working project</option>${commitOptions(repository, currentTip)}</select></label>
    <div class="version-lab-fields">
      <label>Sample rate<select id="vl-sample-rate"><option value="48000">48,000 Hz</option><option value="44100">44,100 Hz</option></select></label>
      <label>Bit depth<select id="vl-bit-depth"><option value="24">24-bit PCM</option><option value="16">16-bit PCM</option></select></label>
    </div>
    <label class="checkbox-row"><input type="checkbox" id="vl-normalize" data-action-id="toggle-export-normalization" aria-label="Disable export normalization" checked /> Normalize to <input type="number" id="vl-target-db" min="-24" max="0" step="0.1" value="-1" aria-label="Normalization target in decibels full scale" /> dBFS peak</label>
    <div id="vl-export-result" class="version-lab-results" role="status" aria-live="polite" aria-atomic="true"></div>
    <div class="dialog-actions">${renderActionButton('cancel-dialog', { className: 'button ghost', type: 'submit', value: 'cancel' })}${renderActionButton('render-and-download-wav', { className: 'button primary', id: 'vl-render-wav' })}</div>
  </form>`;

  const normalizeControl = dialog.querySelector('#vl-normalize');
  const targetControl = dialog.querySelector('#vl-target-db');
  const syncNormalizationControls = () => {
    const action = resolveAction('toggle-export-normalization', { pressed: normalizeControl.checked });
    normalizeControl.setAttribute('aria-label', action.label);
    targetControl.disabled = !normalizeControl.checked;
    if (normalizeControl.checked) targetControl.removeAttribute('aria-disabled');
    else targetControl.setAttribute('aria-disabled', 'true');
  };
  normalizeControl.addEventListener('change', syncNormalizationControls);
  syncNormalizationControls();

  dialog.querySelector('#vl-render-wav').addEventListener('click', async () => {
    const button = dialog.querySelector('#vl-render-wav');
    const result = dialog.querySelector('#vl-export-result');
    setButtonPending(button, true);
    result.textContent = 'Reading native PCM sources and rendering…';
    try {
      const latest = await loadSameRepository(repository.id);
      const project = projectForSource(latest, dialog.querySelector('#vl-export-source').value);
      const options = {
        sampleRate: Number(dialog.querySelector('#vl-sample-rate').value),
        bitDepth: Number(dialog.querySelector('#vl-bit-depth').value),
        normalizeTargetDb: dialog.querySelector('#vl-normalize').checked ? Number(dialog.querySelector('#vl-target-db').value) : null,
      };
      const decoded = await decodeSources(project, options);
      const render = renderProjectToWav(project, decoded, options);
      const blob = new Blob([render.bytes], { type: 'audio/wav' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `${slug(project.name)}-${render.sampleRate}-${render.bitDepth}bit.wav`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      result.innerHTML = `<strong>Rendered ${render.duration.toFixed(2)}s</strong>
        <span>Peak before normalization: ${render.stats.preNormalizePeak.toFixed(4)}</span>
        <span>Normalization gain: ${render.stats.normalizationGain.toFixed(4)}</span>
        <span>Output peak: ${render.stats.outputPeak.toFixed(4)}</span>
        <span>Clipped samples before/after: ${render.stats.preNormalizeClippedSamples}/${render.stats.outputClippedSamples}</span>`;
    } catch (error) {
      result.innerHTML = `<span class="error-text">${escapeHtml(error.message)}</span>`;
    } finally {
      setButtonPending(button, false);
    }
  });
  dialog.showModal();
}

function enhanceEditor() {
  const transport = document.querySelector('.transport');
  let versionExportGroup = transport?.querySelector('#version-export-controls');
  if (transport && !versionExportGroup) {
    versionExportGroup = document.createElement('div');
    versionExportGroup.id = 'version-export-controls';
    versionExportGroup.className = 'command-toolbar-group';
    versionExportGroup.setAttribute('role', 'group');
    versionExportGroup.setAttribute('aria-label', 'Version and export controls');
    transport.append(versionExportGroup);
  }

  if (versionExportGroup && !versionExportGroup.querySelector('#open-version-lab')) {
    const labButton = createActionButton(document, 'open-version-lab', {
      className: 'button ghost',
      id: 'open-version-lab',
    });
    labButton.addEventListener('click', () => openVersionLab().catch((error) => toast(error.message, 'error')));
    versionExportGroup.append(labButton);
  }

  if (versionExportGroup && !versionExportGroup.querySelector('#export-wav')) {
    const exportButton = createActionButton(document, 'export-wav', {
      className: 'button ghost',
      id: 'export-wav',
    });
    exportButton.addEventListener('click', () => openExportDialog().catch((error) => toast(error.message, 'error')));
    versionExportGroup.append(exportButton);
  }

  replaceLegacyMergeButton(document, openGranularMerge);
}

initTooltipController();
const observer = new MutationObserver(enhanceEditor);
observer.observe(document.documentElement, { childList: true, subtree: true });
enhanceEditor();
