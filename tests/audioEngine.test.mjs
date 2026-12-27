import test from 'node:test';
import assert from 'node:assert/strict';

import { AudioEngine, createPlaybackPlan, envelopeGainAt, microphoneErrorMessage, scheduleGainEnvelope } from '../src/audio/audioEngine.js';
import { normalizeProject } from '../src/domain/model.js';

function audioProject() {
  return {
    tracks: [
      { gain: 1, pan: 0, mute: false, solo: false, clips: [
        { id: 'one', assetHash: 'one', start: 0, offset: 0, duration: 4, gain: 1, fadeIn: 1, fadeOut: 1 },
      ] },
      { gain: 0.5, pan: -0.2, mute: false, solo: false, clips: [
        { id: 'two', assetHash: 'two', start: 0, offset: 0, duration: 4, gain: 1, fadeIn: 0, fadeOut: 0 },
      ] },
    ],
  };
}

test('playback plan preserves common timeline delay and seek offsets', () => {
  const plan = createPlaybackPlan(audioProject(), 2);
  assert.equal(plan.length, 2);
  assert.equal(plan[0].timelineDelay, 0);
  assert.equal(plan[0].sourceOffset, 2);
  assert.equal(plan[0].requestedDuration, 2);
});

test('fade envelope reaches silence at clip edges', () => {
  const item = createPlaybackPlan(audioProject(), 0)[0];
  assert.equal(envelopeGainAt(item, 0), 0);
  assert.equal(envelopeGainAt(item, 1), 1);
  assert.equal(envelopeGainAt(item, 4), 0);
});

test('a shortened normalized fade pair retains a nonzero envelope midpoint', () => {
  const project = audioProject();
  project.assets = { one: { duration: 2 }, two: { duration: 4 } };
  project.tracks[0].clips[0].duration = 2;
  project.tracks[0].clips[0].fadeIn = 4;
  project.tracks[0].clips[0].fadeOut = 4;
  const normalized = normalizeProject(project);
  const clip = normalized.tracks[0].clips[0];
  const item = createPlaybackPlan(normalized, 0)[0];
  assert.equal(clip.fadeIn + clip.fadeOut, clip.duration);
  assert.equal(envelopeGainAt(item, 1), 1);
});

test('gain scheduling emits fade ramp points', () => {
  const calls = [];
  const parameter = {
    cancelScheduledValues: (time) => calls.push(['cancel', time]),
    setValueAtTime: (value, time) => calls.push(['set', value, time]),
    linearRampToValueAtTime: (value, time) => calls.push(['ramp', value, time]),
  };
  scheduleGainEnvelope(parameter, createPlaybackPlan(audioProject(), 0)[0], 5, 4);
  assert.deepEqual(calls[1], ['set', 0, 5]);
  assert(calls.some((call) => call[0] === 'ramp' && call[1] === 1 && call[2] === 6));
  assert(calls.some((call) => call[0] === 'ramp' && call[1] === 0 && call[2] === 9));
});

test('first play decodes every source before assigning one aligned start time', async () => {
  const starts = [];
  const context = {
    currentTime: 10,
    state: 'running',
    destination: {},
    decodeAudioData: async (buffer) => {
      await new Promise((resolve) => setTimeout(resolve, new Uint8Array(buffer)[0]));
      return { duration: 4 };
    },
    createBufferSource: () => ({
      connect() { return this; },
      start(when, offset, duration) { starts.push({ when, offset, duration }); },
      stop() {},
    }),
    createGain: () => ({
      gain: { cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} },
      connect() { return this; },
    }),
    createStereoPanner: () => ({ pan: { value: 0 }, connect() { return this; } }),
  };
  const engine = new AudioEngine({
    contextFactory: () => context,
    loadAsset: async (hash) => new Blob([new Uint8Array([hash === 'one' ? 20 : 1])]),
    scheduleLead: 0.1,
  });
  const result = await engine.play(audioProject(), 0);
  assert.equal(result.scheduledSources, 2);
  assert.deepEqual(starts.map((start) => start.when), [10.1, 10.1]);
  engine.stop();
});

test('microphone permission denial and missing devices produce actionable messages', () => {
  assert.match(microphoneErrorMessage({ name: 'NotAllowedError' }), /permission was denied/);
  assert.match(microphoneErrorMessage({ name: 'NotFoundError' }), /No microphone device/);
});

test('stop cancels an in-flight decode before stale audio can play', async () => {
  let releaseDecode;
  const decodeGate = new Promise((resolve) => { releaseDecode = resolve; });
  const starts = [];
  const context = {
    currentTime: 10,
    state: 'running',
    destination: {},
    decodeAudioData: async () => { await decodeGate; return { duration: 4 }; },
    createBufferSource: () => ({
      connect() { return this; },
      start() { starts.push(true); },
      stop() {},
    }),
    createGain: () => ({
      gain: { cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} },
      connect() { return this; },
    }),
    createStereoPanner: () => ({ pan: { value: 0 }, connect() { return this; } }),
  };
  const engine = new AudioEngine({
    contextFactory: () => context,
    loadAsset: async () => new Blob([new Uint8Array([1])]),
  });
  const pending = engine.play(audioProject(), 0);
  engine.stop();
  releaseDecode();
  const result = await pending;
  assert.equal(result.cancelled, true);
  assert.deepEqual(starts, []);
});

test('a newer playback seek supersedes an earlier decode without double scheduling', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const starts = [];
  const context = {
    currentTime: 5,
    state: 'running',
    destination: {},
    decodeAudioData: async () => { await gate; return { duration: 4 }; },
    createBufferSource: () => ({
      connect() { return this; },
      start(when, offset) { starts.push({ when, offset }); },
      stop() {},
    }),
    createGain: () => ({
      gain: { cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} },
      connect() { return this; },
    }),
    createStereoPanner: () => ({ pan: { value: 0 }, connect() { return this; } }),
  };
  const engine = new AudioEngine({
    contextFactory: () => context,
    loadAsset: async () => new Blob([new Uint8Array([1])]),
  });
  const first = engine.play(audioProject(), 0);
  const second = engine.play(audioProject(), 2);
  release();
  const [stale, newest] = await Promise.all([first, second]);
  assert.equal(stale.cancelled, true);
  assert.equal(newest.cancelled, undefined);
  assert.equal(starts.length, 2);
  assert.deepEqual(starts.map((call) => call.offset), [2, 2]);
  engine.stop();
});
