import test from 'node:test';
import assert from 'node:assert/strict';

import { buildMixdownPlan, encodeStereoPcmWav, mixProjectToStereo } from '../src/audio/offlineMixdown.js';
import { createProject } from '../src/domain/model.js';

const HASH = 'f'.repeat(64);

function project(duration = 1) {
  const value = createProject('Safety');
  value.assets[HASH] = { hash: HASH, name: 'fixture.wav', duration };
  value.tracks = [{
    id: 'track', name: 'Track', gain: 1, pan: 0, mute: false, solo: false,
    clips: [{ id: 'clip', assetHash: HASH, name: 'Clip', start: 0, offset: 0, duration, gain: 1, fadeIn: 0, fadeOut: 0 }],
  }];
  return value;
}

function buffer(channelCount = 1) {
  const channels = Array.from({ length: channelCount }, () => new Float32Array(48_000));
  return {
    sampleRate: 48_000,
    length: 48_000,
    numberOfChannels: channelCount,
    getChannelData: (index) => channels[index],
  };
}

test('mixdown plan rejects projects above duration and memory limits before allocation', () => {
  assert.throws(
    () => buildMixdownPlan(project(11), { sampleRate: 48_000, bitDepth: 24, maxDurationSeconds: 10 }),
    /duration/,
  );
  assert.throws(
    () => buildMixdownPlan(project(5), { sampleRate: 48_000, bitDepth: 24, maxWorkingBytes: 1024 }),
    /MiB/,
  );
});

test('mixdown rejects source buffers outside one or two channels', () => {
  assert.throws(
    () => mixProjectToStereo(project(), new Map([[HASH, buffer(3)]]), { sampleRate: 48_000, bitDepth: 24 }),
    /one or two channels/,
  );
  const zeroChannel = { sampleRate: 48_000, length: 48_000, numberOfChannels: 0, getChannelData: () => new Float32Array(48_000) };
  assert.throws(
    () => mixProjectToStereo(project(), new Map([[HASH, zeroChannel]]), { sampleRate: 48_000, bitDepth: 24 }),
    /one or two channels/,
  );
});

test('mixdown plan rejects a RIFF payload too large to encode before allocating output', () => {
  const maximumRiffFramesAt24Bit48k = Math.floor((0xffff_ffff - 36) / 6);
  const duration = (maximumRiffFramesAt24Bit48k + 1) / 48_000;
  assert.throws(
    () => buildMixdownPlan(project(duration), {
      sampleRate: 48_000,
      bitDepth: 24,
      maxDurationSeconds: duration + 1,
      maxWorkingBytes: 16 * 1024 * 1024 * 1024,
    }),
    /RIFF payload limit/,
  );
});

test('mixdown rejects malformed decoded channel data', () => {
  const malformed = buffer(1);
  malformed.length = 48_001;
  assert.throws(
    () => mixProjectToStereo(project(), new Map([[HASH, malformed]]), { sampleRate: 48_000, bitDepth: 24 }),
    /channel data is invalid/,
  );
});

test('mixdown rejects explicit invalid numeric options instead of silently defaulting them', () => {
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1]) {
    assert.throws(() => buildMixdownPlan(project(), { sampleRate: value }), /sample rate/);
    assert.throws(() => buildMixdownPlan(project(), { bitDepth: value }), /bit depth/);
    assert.throws(() => buildMixdownPlan(project(), { maxDurationSeconds: value }), /duration limit/);
    assert.throws(() => buildMixdownPlan(project(), { maxWorkingBytes: value }), /memory limit/);
  }

  const decoded = new Map([[HASH, buffer()]]);
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => mixProjectToStereo(project(), decoded, { normalizeTargetDb: value }), /normalization target/);
    assert.throws(() => mixProjectToStereo(project(), decoded, { normalizeTargetDb: -1, maxNormalizeGain: value }), /normalization gain/);
  }
  assert.throws(() => mixProjectToStereo(project(), decoded, { normalizeTargetDb: -1, maxNormalizeGain: 0 }), /normalization gain/);
});

test('mixdown requires decoded audio only for audible tracks', () => {
  const mutedHash = 'a'.repeat(64);
  const muted = project();
  muted.assets[mutedHash] = { hash: mutedHash, name: 'muted.wav', duration: 1 };
  muted.tracks.push({
    id: 'muted', name: 'Muted', gain: 1, pan: 0, mute: true, solo: false,
    clips: [{ id: 'muted-clip', assetHash: mutedHash, name: 'Muted', start: 0, offset: 0, duration: 1, gain: 1, fadeIn: 0, fadeOut: 0 }],
  });
  assert.doesNotThrow(() => mixProjectToStereo(muted, new Map([[HASH, buffer()]]), { sampleRate: 48_000 }));

  const soloed = project();
  const excludedHash = 'c'.repeat(64);
  soloed.tracks[0].solo = true;
  soloed.assets[excludedHash] = { hash: excludedHash, name: 'excluded.wav', duration: 1 };
  soloed.tracks.push({
    id: 'excluded', name: 'Excluded', gain: 1, pan: 0, mute: false, solo: false,
    clips: [{ id: 'excluded-clip', assetHash: excludedHash, name: 'Excluded', start: 0, offset: 0, duration: 1, gain: 1, fadeIn: 0, fadeOut: 0 }],
  });
  assert.doesNotThrow(() => mixProjectToStereo(soloed, new Map([[HASH, buffer()]]), { sampleRate: 48_000 }));
  assert.throws(() => mixProjectToStereo(soloed, new Map(), { sampleRate: 48_000 }), /missing/);
});

test('inaudible clip endpoints do not inflate an audible mixdown plan', () => {
  const audible = project(1);
  const mutedHash = 'd'.repeat(64);
  audible.assets[mutedHash] = { hash: mutedHash, name: 'long-muted.wav', duration: 10_000 };
  audible.tracks.push({
    id: 'long-muted', name: 'Long muted', gain: 1, pan: 0, mute: true, solo: false,
    clips: [{ id: 'long-muted-clip', assetHash: mutedHash, name: 'Long muted', start: 0, offset: 0, duration: 10_000, gain: 1, fadeIn: 0, fadeOut: 0 }],
  });

  const plan = buildMixdownPlan(audible, { sampleRate: 48_000, maxDurationSeconds: 2 });
  assert.equal(plan.duration, 1);
  assert.equal(plan.frameCount, 48_000);
});

test('zero-gain sources are omitted from source reachability for tracks and clips', () => {
  const missingTrackHash = 'e'.repeat(64);
  const trackCase = project();
  trackCase.assets[missingTrackHash] = { hash: missingTrackHash, name: 'zero-track.wav', duration: 1 };
  trackCase.tracks.push({
    id: 'zero-track', name: 'Zero track', gain: 0, pan: 0, mute: false, solo: false,
    clips: [{ id: 'zero-track-clip', assetHash: missingTrackHash, name: 'Zero track', start: 0, offset: 0, duration: 1, gain: 1, fadeIn: 0, fadeOut: 0 }],
  });
  assert.doesNotThrow(() => mixProjectToStereo(trackCase, new Map([[HASH, buffer()]]), { sampleRate: 48_000 }));

  const missingClipHash = 'd'.repeat(64);
  const clipCase = project();
  clipCase.assets[missingClipHash] = { hash: missingClipHash, name: 'zero-clip.wav', duration: 1 };
  clipCase.tracks[0].clips.push({
    id: 'zero-clip', assetHash: missingClipHash, name: 'Zero clip', start: 0, offset: 0, duration: 1, gain: 0, fadeIn: 0, fadeOut: 0,
  });
  assert.doesNotThrow(() => mixProjectToStereo(clipCase, new Map([[HASH, buffer()]]), { sampleRate: 48_000 }));
});

test('long zero-gain clips do not inflate duration or memory planning', () => {
  const value = project();
  const longHash = '9'.repeat(64);
  value.assets[longHash] = { hash: longHash, name: 'long-zero.wav', duration: 10_000 };
  value.tracks[0].clips.push({
    id: 'long-zero', assetHash: longHash, name: 'Long zero', start: 0, offset: 0, duration: 10_000, gain: 0, fadeIn: 0, fadeOut: 0,
  });
  const plan = buildMixdownPlan(value, { sampleRate: 48_000, maxDurationSeconds: 2, maxWorkingBytes: 2 * 1024 * 1024 });
  assert.equal(plan.duration, 1);
  assert.equal(plan.items.length, 1);
});

test('all-zero-gain projects reject with the explicit nothing-audible error', () => {
  const zeroTrack = project();
  zeroTrack.tracks[0].gain = 0;
  assert.throws(() => buildMixdownPlan(zeroTrack), /nothing audible to render/);

  const zeroClip = project();
  zeroClip.tracks[0].clips[0].gain = 0;
  assert.throws(() => buildMixdownPlan(zeroClip), /nothing audible to render/);
});

test('tiny positive gain remains audible and still requires its source', () => {
  const tiny = project();
  tiny.tracks[0].clips[0].gain = 1e-12;
  const plan = buildMixdownPlan(tiny, { sampleRate: 48_000 });
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].gain, 1e-12);
  assert.throws(() => mixProjectToStereo(tiny, new Map(), { sampleRate: 48_000 }), /missing/);
});

test('empty or fully inaudible projects fail with an explicit nothing-to-render error', () => {
  const empty = createProject('Empty');
  empty.tracks = [];
  assert.throws(() => buildMixdownPlan(empty), /nothing audible to render/);

  const inaudible = project();
  inaudible.tracks[0].mute = true;
  assert.throws(() => buildMixdownPlan(inaudible), /nothing audible to render/);
});

test('non-finite decoded samples and direct PCM encoder samples fail before WAV output', () => {
  const samples = new Float32Array(48_000);
  samples[10] = Number.NaN;
  const malformed = {
    sampleRate: 48_000,
    length: samples.length,
    numberOfChannels: 1,
    getChannelData: () => samples,
  };
  assert.throws(
    () => mixProjectToStereo(project(), new Map([[HASH, malformed]]), { sampleRate: 48_000 }),
    /non-finite sample/,
  );
  assert.throws(
    () => encodeStereoPcmWav(new Float32Array([Number.NaN]), new Float32Array([0]), { sampleRate: 48_000 }),
    /finite left samples/,
  );
});
