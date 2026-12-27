import test from 'node:test';
import assert from 'node:assert/strict';

import { decodePcmWav } from '../src/audio/pcmWavDecoder.js';

function ascii(text) {
  return Uint8Array.from([...text].map((character) => character.charCodeAt(0)));
}

function concat(parts) {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function chunk(id, payload) {
  const header = new Uint8Array(8);
  header.set(ascii(id), 0);
  new DataView(header.buffer).setUint32(4, payload.length, true);
  return concat([header, payload, ...(payload.length % 2 ? [new Uint8Array(1)] : [])]);
}

function pcmPayload(samples, bitDepth) {
  const bytesPerSample = bitDepth / 8;
  const bytes = new Uint8Array(samples.length * bytesPerSample);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => {
    const offset = index * bytesPerSample;
    if (bitDepth === 16) {
      view.setInt16(offset, sample, true);
      return;
    }
    const packed = sample < 0 ? sample + 0x1000000 : sample;
    bytes[offset] = packed & 0xff;
    bytes[offset + 1] = (packed >>> 8) & 0xff;
    bytes[offset + 2] = (packed >>> 16) & 0xff;
  });
  return bytes;
}

function wav({
  channels = 1,
  sampleRate = 48_000,
  bitDepth = 16,
  formatCode = 1,
  samples = [0],
  before = [],
  between = [],
  after = [],
  dataBeforeFmt = false,
} = {}) {
  const bytesPerSample = bitDepth / 8;
  const fmt = new Uint8Array(16);
  const view = new DataView(fmt.buffer);
  view.setUint16(0, formatCode, true);
  view.setUint16(2, channels, true);
  view.setUint32(4, sampleRate, true);
  view.setUint32(8, sampleRate * channels * bytesPerSample, true);
  view.setUint16(12, channels * bytesPerSample, true);
  view.setUint16(14, bitDepth, true);
  const fmtChunk = chunk('fmt ', fmt);
  const dataChunk = chunk('data', pcmPayload(samples, bitDepth));
  const parts = dataBeforeFmt
    ? [...before.map((entry) => chunk(entry.id, entry.payload)), dataChunk, ...between.map((entry) => chunk(entry.id, entry.payload)), fmtChunk, ...after.map((entry) => chunk(entry.id, entry.payload))]
    : [...before.map((entry) => chunk(entry.id, entry.payload)), fmtChunk, ...between.map((entry) => chunk(entry.id, entry.payload)), dataChunk, ...after.map((entry) => chunk(entry.id, entry.payload))];
  const payload = concat([ascii('WAVE'), ...parts]);
  const header = new Uint8Array(8);
  header.set(ascii('RIFF'), 0);
  new DataView(header.buffer).setUint32(4, payload.length, true);
  return concat([header, payload]);
}

test('decodes mono signed 16-bit PCM and preserves a 44100 Hz source rate', () => {
  const decoded = decodePcmWav(wav({ sampleRate: 44_100, samples: [-0x8000, 0, 0x7fff] }));
  assert.equal(decoded.sampleRate, 44_100);
  assert.equal(decoded.length, 3);
  assert.equal(decoded.numberOfChannels, 1);
  assert.deepEqual([...decoded.getChannelData(0)], [-1, 0, Math.fround(0x7fff / 0x8000)]);
});

test('decodes stereo signed 16-bit PCM and preserves channel frames', () => {
  const decoded = decodePcmWav(wav({ channels: 2, sampleRate: 48_000, samples: [-0x8000, 0x7fff, 0, -0x4000] }));
  assert.equal(decoded.sampleRate, 48_000);
  assert.equal(decoded.length, 2);
  assert.equal(decoded.numberOfChannels, 2);
  assert.deepEqual([...decoded.getChannelData(0)], [-1, 0]);
  assert.deepEqual([...decoded.getChannelData(1)], [Math.fround(0x7fff / 0x8000), -0.5]);
});

test('decodes mono signed 24-bit PCM with deterministic full-scale conversion', () => {
  const decoded = decodePcmWav(wav({ bitDepth: 24, samples: [-0x800000, 0, 0x7fffff] }));
  assert.equal(decoded.sampleRate, 48_000);
  assert.deepEqual([...decoded.getChannelData(0)], [-1, 0, Math.fround(0x7fffff / 0x800000)]);
});

test('decodes stereo signed 24-bit PCM', () => {
  const decoded = decodePcmWav(wav({ channels: 2, bitDepth: 24, sampleRate: 44_100, samples: [-0x800000, 0x7fffff, 0x400000, -0x400000] }));
  assert.equal(decoded.sampleRate, 44_100);
  assert.equal(decoded.length, 2);
  assert.deepEqual([...decoded.getChannelData(0)], [-1, 0.5]);
  assert.deepEqual([...decoded.getChannelData(1)], [Math.fround(0x7fffff / 0x800000), -0.5]);
});

test('accepts unknown chunks, arbitrary fmt/data order, and padded odd-sized chunks', () => {
  const source = wav({
    sampleRate: 44_100,
    samples: [0x4000],
    before: [{ id: 'JUNK', payload: Uint8Array.from([1, 2, 3]) }],
    between: [{ id: 'LIST', payload: Uint8Array.from([4]) }],
    after: [{ id: 'note', payload: Uint8Array.from([5, 6, 7]) }],
    dataBeforeFmt: true,
  });
  const decoded = decodePcmWav(source);
  assert.equal(decoded.sampleRate, 44_100);
  assert.deepEqual([...decoded.getChannelData(0)], [0.5]);
});

test('rejects truncated RIFF data, invalid chunk sizes, and unsupported PCM variants', () => {
  const valid = wav();
  assert.throws(() => decodePcmWav(valid.subarray(0, 11)), /truncated/);

  const invalidChunk = valid.slice();
  new DataView(invalidChunk.buffer).setUint32(40, 0xffff_ffff, true);
  assert.throws(() => decodePcmWav(invalidChunk), /exceeds the RIFF boundary/);

  assert.throws(() => decodePcmWav(wav({ formatCode: 3 })), /PCM format code 1/);
  assert.throws(() => decodePcmWav(wav({ bitDepth: 32 })), /bit depth 32/);
  assert.throws(() => decodePcmWav(wav({ channels: 3, samples: [0, 0, 0] })), /channel count 3/);
  assert.throws(() => decodePcmWav(wav({ sampleRate: 96_000 })), /sample rate 96000/);
});
