import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildMixdownPlan,
  encodeStereoPcmWav,
  fadeGainAt,
  inspectPcmWavHeader,
  mixProjectToStereo,
  renderProjectToWav,
} from '../src/audio/offlineMixdown.js';
import { createProject } from '../src/domain/model.js';

function buffer(channels, sampleRate = 48_000) {
  return {
    sampleRate,
    numberOfChannels: channels.length,
    length: channels[0].length,
    duration: channels[0].length / sampleRate,
    getChannelData: (index) => channels[index],
  };
}

function projectWithClip({ hash = 'a'.repeat(64), duration = 1, start = 0, offset = 0, gain = 1, pan = 0, fadeIn = 0, fadeOut = 0 } = {}) {
  const project = createProject('Mix');
  project.tracks = [{ id: 'track_one', name: 'One', gain: 1, pan, mute: false, solo: false, clips: [{ id: 'clip_one', assetHash: hash, name: 'One', start, offset, duration, gain, fadeIn, fadeOut }] }];
  project.assets[hash] = { hash, duration: offset + duration, name: 'one.wav' };
  return project;
}

test('mixdown plan validates format and duration', () => {
  const plan = buildMixdownPlan(projectWithClip(), { sampleRate: 44_100, bitDepth: 16 });
  assert.equal(plan.sampleRate, 44_100);
  assert.equal(plan.bitDepth, 16);
  assert.equal(plan.frameCount, 44_100);
  assert.throws(() => buildMixdownPlan(projectWithClip(), { sampleRate: 32_000 }), /44100 or 48000/);
});

test('fade gain reaches zero at edges and unity between fades', () => {
  const clip = { duration: 4, fadeIn: 1, fadeOut: 1 };
  assert.equal(fadeGainAt(clip, 0), 0);
  assert.equal(fadeGainAt(clip, 1), 1);
  assert.equal(fadeGainAt(clip, 2), 1);
  assert.equal(fadeGainAt(clip, 4), 0);
});

test('mono source is mixed to aligned stereo output', () => {
  const hash = 'a'.repeat(64);
  const source = new Float32Array(48_000).fill(0.5);
  const result = mixProjectToStereo(projectWithClip({ hash }), new Map([[hash, buffer([source])]]), { sampleRate: 48_000, bitDepth: 24 });
  assert.equal(result.left.length, 48_000);
  assert.ok(result.left[20_000] > 0.3);
  assert.equal(result.left[20_000], result.right[20_000]);
});

test('source sample rate is linearly resampled to the target rate', () => {
  const hash = 'b'.repeat(64);
  const source = new Float32Array(24_000);
  source[12_000] = 1;
  const result = mixProjectToStereo(projectWithClip({ hash }), new Map([[hash, buffer([source], 24_000)]]), { sampleRate: 48_000, bitDepth: 24 });
  const peakIndex = result.left.reduce((best, value, index, data) => Math.abs(value) > Math.abs(data[best]) ? index : best, 0);
  assert.ok(Math.abs(peakIndex - 24_000) <= 1);
});

test('normalization reports clipping and scales peak to the requested target', () => {
  const hash = 'c'.repeat(64);
  const source = new Float32Array(48_000).fill(1);
  const project = projectWithClip({ hash, gain: 2 });
  const result = mixProjectToStereo(project, new Map([[hash, buffer([source])]]), { sampleRate: 48_000, bitDepth: 24, normalizeTargetDb: -6 });
  assert.ok(result.stats.preNormalizePeak > 1);
  assert.ok(result.stats.preNormalizeClippedSamples > 0);
  assert.ok(Math.abs(result.stats.outputPeak - 10 ** (-6 / 20)) < 0.0001);
  assert.equal(result.stats.outputClippedSamples, 0);
});

test('missing decoded sources fail closed', () => {
  assert.throws(() => mixProjectToStereo(projectWithClip(), new Map(), { sampleRate: 48_000 }), /missing/);
});

test('16-bit and 24-bit WAV encoders produce valid RIFF headers and payload sizes', () => {
  const left = new Float32Array([0, 0.5, -0.5, 1]);
  const right = new Float32Array([0, -0.5, 0.5, -1]);
  for (const bitDepth of [16, 24]) {
    const bytes = encodeStereoPcmWav(left, right, { sampleRate: 48_000, bitDepth });
    const header = inspectPcmWavHeader(bytes);
    assert.equal(header.riff, 'RIFF');
    assert.equal(header.wave, 'WAVE');
    assert.equal(header.format, 1);
    assert.equal(header.channels, 2);
    assert.equal(header.sampleRate, 48_000);
    assert.equal(header.bitDepth, bitDepth);
    assert.equal(header.dataBytes, left.length * 2 * bitDepth / 8);
    assert.equal(bytes.length, 44 + header.dataBytes);
  }
});

test('renderProjectToWav returns PCM bytes and mix statistics', () => {
  const hash = 'd'.repeat(64);
  const source = new Float32Array(4_800).fill(0.25);
  const project = projectWithClip({ hash, duration: 0.1 });
  const result = renderProjectToWav(project, new Map([[hash, buffer([source])]]), { sampleRate: 48_000, bitDepth: 24 });
  assert.equal(inspectPcmWavHeader(result.bytes).dataBytes, 4_800 * 6);
  assert.ok(result.stats.outputPeak > 0);
});

test('identical normalized project state and decoded sources produce byte-identical WAV output', () => {
  const hash = 'e'.repeat(64);
  const source = new Float32Array(4_800);
  source[240] = 0.5;
  const project = projectWithClip({ hash, duration: 0.1, start: 0.02, pan: -0.25 });
  const decoded = new Map([[hash, buffer([source])]]);
  const options = { sampleRate: 48_000, bitDepth: 24, normalizeTargetDb: null };

  const first = renderProjectToWav(project, decoded, options);
  const second = renderProjectToWav(project, decoded, options);
  assert.deepEqual(first.bytes, second.bytes);
});
