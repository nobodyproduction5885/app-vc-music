import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, normalizeProject, projectDuration } from '../src/domain/model.js';

test('projectDuration returns the furthest clip end', () => {
  const project = createProject('Duration');
  project.tracks[0].clips.push({ id: 'a', start: 5, duration: 2, offset: 0, gain: 1 });
  project.tracks[1].clips.push({ id: 'b', start: 1, duration: 12, offset: 0, gain: 1 });
  assert.equal(projectDuration(project), 13);
});

test('normalizeProject clamps unsafe mixer and timing values', () => {
  const project = createProject('Normalize');
  project.bpm = 900;
  project.tracks[0].gain = -4;
  project.tracks[0].pan = 9;
  project.tracks[0].clips.push({ id: 'a', start: -5, duration: 0, offset: -1, gain: 7 });
  const normalized = normalizeProject(project);
  assert.equal(normalized.bpm, 300);
  assert.equal(normalized.tracks[0].gain, 0);
  assert.equal(normalized.tracks[0].pan, 1);
  assert.equal(normalized.tracks[0].clips[0].start, 0);
  assert.equal(normalized.tracks[0].clips[0].duration, 0.01);
  assert.equal(normalized.tracks[0].clips[0].gain, 2);
});
