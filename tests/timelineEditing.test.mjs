import test from 'node:test';
import assert from 'node:assert/strict';

import { createProject, createTrack, normalizeProject } from '../src/domain/model.js';
import {
  cleanStemName,
  createWorkingHistory,
  deleteTrack,
  getClipTrimBounds,
  moveClip,
  naturalStemSort,
  recordWorkingSnapshot,
  redoWorkingSnapshot,
  reorderTrack,
  setClipFades,
  snapTime,
  splitClip,
  trimClipEnd,
  trimClipStart,
  undoWorkingSnapshot,
} from '../src/domain/timelineEditing.js';

const HASH = 'a'.repeat(64);

function editingProject() {
  const project = createProject('Editing');
  project.assets[HASH] = { hash: HASH, name: 'take.wav', duration: 10, size: 1, type: 'audio/wav', peaks: [] };
  project.tracks[0].clips.push({
    id: 'clip_one', assetHash: HASH, name: 'Take', start: 1, offset: 0, duration: 8, gain: 1, fadeIn: 0, fadeOut: 0,
  });
  return project;
}

test('snapTime uses beat subdivisions and can be disabled', () => {
  assert.equal(snapTime(0.62, 120, 1, true), 0.5);
  assert.equal(snapTime(0.62, 120, 2, true), 0.5);
  assert.equal(snapTime(0.62, 120, 4, true), 0.625);
  assert.equal(snapTime(0.62, 120, 4, false), 0.62);
});

test('moveClip changes timeline position and target track', () => {
  const project = editingProject();
  moveClip(project, 'clip_one', project.tracks[1].id, 2.62, { enabled: true, subdivision: 4 });
  assert.equal(project.tracks[0].clips.length, 0);
  assert.equal(project.tracks[1].clips[0].start, 2.625);
});

test('start trim preserves the original end while advancing source offset', () => {
  const project = editingProject();
  const clip = trimClipStart(project, 'clip_one', 3, { enabled: false });
  assert.equal(clip.start, 3);
  assert.equal(clip.offset, 2);
  assert.equal(clip.duration, 6);
});

test('a clip without source pre-roll cannot be extended earlier', () => {
  const project = editingProject();
  const clip = trimClipStart(project, 'clip_one', -10, { enabled: false });
  assert.equal(clip.start, 1);
  assert.equal(clip.offset, 0);
  assert.equal(clip.duration, 8);
  assert.equal(clip.start + clip.duration, 9);
});

test('left trim consumes only available source pre-roll and preserves the timeline end', () => {
  const project = editingProject();
  const clip = project.tracks[0].clips[0];
  clip.start = 3;
  clip.offset = 2;
  clip.duration = 6;
  const trimmed = trimClipStart(project, 'clip_one', 0, { enabled: false });
  assert.equal(trimmed.start, 1);
  assert.equal(trimmed.offset, 0);
  assert.equal(trimmed.duration, 8);
  assert.equal(trimmed.start + trimmed.duration, 9);
  assert.ok(trimmed.offset + trimmed.duration <= project.assets[HASH].duration);
});

test('snapping cannot move a left trim past the source-bound lower limit', () => {
  const project = editingProject();
  const clip = project.tracks[0].clips[0];
  clip.start = 1.1;
  clip.offset = 0.1;
  clip.duration = 8;
  const trimmed = trimClipStart(project, 'clip_one', 0.7, { enabled: true, subdivision: 1 });
  assert.equal(trimmed.start, 1);
  assert.equal(trimmed.offset, 0);
  assert.equal(trimmed.start + trimmed.duration, 9.1);
});

test('end trim never exceeds available source duration', () => {
  const project = editingProject();
  const clip = trimClipEnd(project, 'clip_one', 99, { enabled: false });
  assert.equal(clip.start + clip.duration, 11);
});

test('trim bounds describe zero and nonzero source pre-roll and preserve minimum duration', () => {
  const project = editingProject();
  let bounds = getClipTrimBounds(project, 'clip_one');
  assert.equal(bounds.startMinimum, 1);
  assert.equal(bounds.startMaximum, 8.99);
  assert.equal(bounds.endMinimum, 1.01);

  const clip = project.tracks[0].clips[0];
  clip.start = 3;
  clip.offset = 2;
  clip.duration = 6;
  bounds = getClipTrimBounds(project, clip);
  assert.equal(bounds.startMinimum, 1);
  assert.equal(bounds.startMaximum, 8.99);
  assert.equal(bounds.endMinimum, 3.01);
});

test('trim end maximum follows remaining source duration instead of the visible timeline', () => {
  const project = editingProject();
  const clip = project.tracks[0].clips[0];
  clip.start = 20;
  clip.offset = 4;
  clip.duration = 2;
  project.assets[HASH].duration = 7;
  const bounds = getClipTrimBounds(project, clip);
  assert.equal(bounds.endMaximum, 23);
  const trimmed = trimClipEnd(project, clip.id, 60, { enabled: false });
  assert.equal(trimmed.start + trimmed.duration, bounds.endMaximum);
});

test('missing source metadata uses the visible source span as the trim fallback', () => {
  const project = editingProject();
  const clip = project.tracks[0].clips[0];
  clip.start = 4;
  clip.offset = 2;
  clip.duration = 3;
  delete project.assets[HASH];
  const bounds = getClipTrimBounds(project, clip);
  assert.equal(bounds.startMinimum, 2);
  assert.equal(bounds.endMaximum, 7);
});

test('snapped keyboard-sized trim requests cannot escape their announced bounds', () => {
  const project = editingProject();
  const clip = project.tracks[0].clips[0];
  clip.start = 1.1;
  clip.offset = 0.1;
  clip.duration = 8;
  const before = getClipTrimBounds(project, clip);
  trimClipStart(project, clip.id, -100, { enabled: true, subdivision: 1 });
  assert.equal(clip.start, before.startMinimum);
  let current = getClipTrimBounds(project, clip);
  trimClipStart(project, clip.id, 100, { enabled: true, subdivision: 1 });
  assert.ok(clip.start >= current.startMinimum && clip.start <= current.startMaximum);
  current = getClipTrimBounds(project, clip);
  trimClipEnd(project, clip.id, 100, { enabled: true, subdivision: 1 });
  assert.ok(clip.start + clip.duration >= current.endMinimum);
  assert.ok(clip.start + clip.duration <= current.endMaximum);
});

test('split creates two source-contiguous clips', () => {
  const project = editingProject();
  const { left, right } = splitClip(project, 'clip_one', 4);
  assert.equal(left.duration, 3);
  assert.equal(right.start, 4);
  assert.equal(right.offset, 3);
  assert.equal(right.duration, 5);
  assert.notEqual(left.id, right.id);
});

test('split rejects a playhead outside the clip interior', () => {
  const project = editingProject();
  assert.throws(() => splitClip(project, 'clip_one', 1), /inside the clip/);
});

test('fades are clamped and scaled so they fit the clip', () => {
  const project = editingProject();
  const clip = setClipFades(project, 'clip_one', 7, 7);
  assert.equal(clip.fadeIn + clip.fadeOut, clip.duration);
  assert.equal(clip.fadeIn, 4);
});

test('project normalization scales existing fades after duration is reduced', () => {
  const project = editingProject();
  const clip = project.tracks[0].clips[0];
  clip.duration = 2;
  clip.fadeIn = 4;
  clip.fadeOut = 2;
  const normalized = normalizeProject(project).tracks[0].clips[0];
  assert.equal(normalized.duration, 2);
  assert.equal(normalized.fadeIn, 1);
  assert.equal(normalized.fadeOut, 1);
  assert.ok(normalized.fadeIn + normalized.fadeOut <= normalized.duration);
});

test('project normalization preserves an existing non-overlapping fade pair', () => {
  const project = editingProject();
  const clip = project.tracks[0].clips[0];
  clip.fadeIn = 1.25;
  clip.fadeOut = 0.75;
  const normalized = normalizeProject(project).tracks[0].clips[0];
  assert.equal(normalized.fadeIn, 1.25);
  assert.equal(normalized.fadeOut, 0.75);
});

test('working history undo and redo do not include repository commits', () => {
  const project = editingProject();
  const history = createWorkingHistory(project);
  project.bpm = 90;
  recordWorkingSnapshot(history, project);
  project.bpm = 80;
  recordWorkingSnapshot(history, project);
  assert.equal(undoWorkingSnapshot(history).bpm, 90);
  assert.equal(undoWorkingSnapshot(history).bpm, 120);
  assert.equal(redoWorkingSnapshot(history).bpm, 90);
});

test('natural stem ordering and cleaned names are musician-friendly', () => {
  const files = [{ name: '10_Guitar.wav' }, { name: '2_Drums.wav' }, { name: '01-Vocals.wav' }];
  assert.deepEqual(naturalStemSort(files).map((file) => file.name), ['01-Vocals.wav', '2_Drums.wav', '10_Guitar.wav']);
  assert.equal(cleanStemName('01-Vocals.wav'), 'Vocals');
  assert.equal(cleanStemName('10_Guitar.wav'), 'Guitar');
});

test('tracks can be reordered but a project cannot delete its final track', () => {
  const project = editingProject();
  const first = project.tracks[0].id;
  assert.equal(reorderTrack(project, first, 1), true);
  assert.equal(project.tracks[1].id, first);
  while (project.tracks.length > 1) deleteTrack(project, project.tracks[0].id);
  assert.throws(() => deleteTrack(project, project.tracks[0].id), /at least one track/);
  project.tracks.push(createTrack('Again'));
  assert.equal(project.tracks.length, 2);
});
