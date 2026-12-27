import test from 'node:test';
import assert from 'node:assert/strict';

import { decodeDeterministicPcmSources } from '../src/audio/deterministicPcmSourceDecoder.js';
import { inspectPcmWavHeader, renderProjectToWav } from '../src/audio/offlineMixdown.js';
import { createProject } from '../src/domain/model.js';

function monoPcm16Wav(sampleRate, samples) {
  const data = new Uint8Array(samples.length * 2);
  const dataView = new DataView(data.buffer);
  samples.forEach((sample, index) => dataView.setInt16(index * 2, sample, true));
  const bytes = new Uint8Array(44 + data.length);
  const view = new DataView(bytes.buffer);
  for (const [offset, text] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
    for (let index = 0; index < text.length; index += 1) bytes[offset + index] = text.charCodeAt(index);
  }
  view.setUint32(4, 36 + data.length, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, data.length, true);
  bytes.set(data, 44);
  return bytes;
}

function projectFor(hash, duration) {
  const project = createProject('Native rate source');
  project.assets[hash] = { hash, name: 'fixture.wav', duration };
  project.tracks = [{
    id: 'track', name: 'Track', gain: 1, pan: -1, mute: false, solo: false,
    clips: [{ id: 'clip', assetHash: hash, name: 'Fixture', start: 0.2, offset: 0, duration, gain: 1, fadeIn: 0, fadeOut: 0 }],
  }];
  return project;
}

function peakIndex(samples) {
  return samples.reduce((best, value, index, values) => Math.abs(value) > Math.abs(values[best]) ? index : best, 0);
}

test('deterministic PCM source decoding does not invoke AudioContext and ignores mocked device rates', async () => {
  const hash = 'a'.repeat(64);
  const samples = new Int16Array(44_100);
  samples[4_410] = 0x7fff;
  const blob = new Blob([monoPcm16Wav(44_100, samples)], { type: 'audio/wav' });
  const originalContext = globalThis.AudioContext;
  let contextCalls = 0;
  try {
    const project = projectFor(hash, 0.3);
    const renders = [];
    for (const hostRate of [44_100, 48_000]) {
      globalThis.AudioContext = class {
        constructor() {
          contextCalls += 1;
          this.sampleRate = hostRate;
        }
      };
      const decoded = await decodeDeterministicPcmSources([hash], async () => blob);
      assert.equal(decoded.get(hash).sampleRate, 44_100);
      renders.push(renderProjectToWav(project, decoded, { sampleRate: 48_000, bitDepth: 24, normalizeTargetDb: null }));
    }
    assert.equal(contextCalls, 0);
    assert.deepEqual(renders[0].bytes, renders[1].bytes);
  } finally {
    if (originalContext === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = originalContext;
  }
});

test('native 44100 PCM feeds deterministic 44100 to 48000 conversion', async () => {
  const hash = 'b'.repeat(64);
  const samples = new Int16Array(44_100);
  samples[4_410] = 0x7fff;
  const decoded = await decodeDeterministicPcmSources([hash], async () => new Blob([monoPcm16Wav(44_100, samples)], { type: 'audio/wav' }));
  const render = renderProjectToWav(projectFor(hash, 0.3), decoded, { sampleRate: 48_000, bitDepth: 24, normalizeTargetDb: null });
  assert.equal(decoded.get(hash).sampleRate, 44_100);
  assert.equal(inspectPcmWavHeader(render.bytes).sampleRate, 48_000);
  assert.ok(Math.abs(peakIndex(render.left) - 14_400) <= 1);
});

test('native 48000 PCM feeds deterministic 48000 to 44100 conversion', async () => {
  const hash = 'c'.repeat(64);
  const samples = new Int16Array(48_000);
  samples[4_800] = 0x7fff;
  const decoded = await decodeDeterministicPcmSources([hash], async () => new Blob([monoPcm16Wav(48_000, samples)], { type: 'audio/wav' }));
  const render = renderProjectToWav(projectFor(hash, 0.3), decoded, { sampleRate: 44_100, bitDepth: 16, normalizeTargetDb: null });
  assert.equal(decoded.get(hash).sampleRate, 48_000);
  assert.equal(inspectPcmWavHeader(render.bytes).sampleRate, 44_100);
  assert.ok(Math.abs(peakIndex(render.left) - 13_230) <= 1);
});

test('unsupported bytes reject under the explicit deterministic export policy', async () => {
  const hash = 'd'.repeat(64);
  await assert.rejects(
    () => decodeDeterministicPcmSources([hash], async () => new Blob(['not a WAV'], { type: 'audio/webm' })),
    /Deterministic WAV export supports RIFF PCM 16\/24-bit mono\/stereo/,
  );
});
