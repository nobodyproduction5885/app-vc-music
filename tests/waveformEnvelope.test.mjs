import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeAudioBuffer, sampleClipEnvelope } from '../src/audio/waveformEnvelope.js';

function buffer(channels, duration = 2) {
  return {
    length: channels[0].length,
    duration,
    numberOfChannels: channels.length,
    getChannelData: (index) => Float32Array.from(channels[index]),
  };
}

test('min/max summary preserves polarity and both stereo channels', () => {
  const summary = summarizeAudioBuffer(buffer([
    [0, 0.75, 0, -0.5, 0, 0, 0, 0],
    [0, 0, 0, 0, -0.9, 0, 0.7, 0],
  ]), 4);
  assert.equal(summary.bins, 4);
  assert.equal(summary.channels.length, 2);
  assert.deepEqual([...summary.channels[0].max], [0.75, 0, 0, 0]);
  assert.deepEqual([...summary.channels[0].min], [0, -0.5, 0, 0]);
  assert(Math.abs(summary.channels[1].min[2] + 0.9) < 0.001);
  assert(Math.abs(summary.channels[1].max[3] - 0.7) < 0.001);
});

test('trimmed and split clips read only their source-time segment', () => {
  const summary = summarizeAudioBuffer(buffer([[0.8, 0, 0.7, 0, 0, 0, -1, 0]]), 8);
  const left = sampleClipEnvelope(summary, 0, 1, 4);
  const right = sampleClipEnvelope(summary, 1, 1, 4);
  assert(left.channels[0].max.some((peak) => peak > 0.7));
  assert(left.channels[0].min.every((peak) => peak >= 0));
  assert(right.channels[0].max.every((peak) => peak === 0));
  assert(right.channels[0].min.some((peak) => peak === -1));
});

test('waveform columns stay bounded across zoom and missing/invalid coordinates fail', () => {
  const summary = summarizeAudioBuffer(buffer([[0, -1, 0, 0.5]]), 30000);
  assert.equal(summary.bins, 4);
  assert.equal(sampleClipEnvelope(summary, 0, 2, 30000).columns, 4096);
  assert.equal(sampleClipEnvelope(summary, 99, 2, 1).columns, 1);
  assert.throws(() => sampleClipEnvelope(summary, NaN, 2, 8), /invalid/);
  assert.throws(() => summarizeAudioBuffer({ duration: 2, length: 0, numberOfChannels: 1 }), /invalid/);
});

test('right-channel-only and silent source waveforms remain truthful', () => {
  const summary = summarizeAudioBuffer(buffer([[0, 0, 0, 0], [0, -1, 0, 1]]), 4);
  const view = sampleClipEnvelope(summary, 0, 2, 4);
  assert(view.channels[0].max.every((v) => v === 0));
  assert(view.channels[0].min.every((v) => v === 0));
  assert(view.channels[1].min.some((v) => v === -1));
  assert(view.channels[1].max.some((v) => v === 1));
});
