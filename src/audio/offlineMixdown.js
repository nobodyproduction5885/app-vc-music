import { clamp } from '../domain/model.js';

const VALID_SAMPLE_RATES = new Set([44_100, 48_000]);
const VALID_BIT_DEPTHS = new Set([16, 24]);
const DEFAULT_MAX_DURATION_SECONDS = 10 * 60;
const DEFAULT_MAX_WORKING_BYTES = 384 * 1024 * 1024;
const MAX_RIFF_DATA_BYTES = 0xffff_ffff - 36;

function optionObject(options) {
  if (options == null) return {};
  if (typeof options !== 'object') throw new Error('Mixdown options must be an object.');
  return options;
}

function finiteOption(options, key, fallback, label) {
  const value = options[key] === undefined ? fallback : Number(options[key]);
  if (!Number.isFinite(value)) throw new Error(`${label} is invalid.`);
  return value;
}

function positiveOption(options, key, fallback, label) {
  const value = finiteOption(options, key, fallback, label);
  if (value <= 0) throw new Error(`${label} is invalid.`);
  return value;
}

function finiteProjectValue(value, fallback, label) {
  const numeric = value === undefined || value === null ? fallback : Number(value);
  if (!Number.isFinite(numeric)) throw new Error(`Mixdown ${label} is invalid.`);
  return numeric;
}

function hasFiniteSamples(data) {
  for (let index = 0; index < data.length; index += 1) {
    if (!Number.isFinite(data[index])) return false;
  }
  return true;
}

function assertFiniteStereoChannel(channel, label) {
  for (let index = 0; index < channel.length; index += 1) {
    if (!Number.isFinite(channel[index])) throw new Error(`WAV encoding requires finite ${label} samples.`);
  }
}

function decodedAsset(decodedAssets, hash) {
  if (decodedAssets instanceof Map) return decodedAssets.get(hash) ?? null;
  return decodedAssets?.[hash] ?? null;
}

function channelData(buffer, channel) {
  if (!buffer || typeof buffer.getChannelData !== 'function') return null;
  return buffer.getChannelData(channel);
}

function sampleLinear(data, position) {
  if (!data || !Number.isFinite(position) || position < 0 || position >= data.length) return 0;
  const lower = Math.floor(position);
  const upper = Math.min(data.length - 1, lower + 1);
  const fraction = position - lower;
  return data[lower] + (data[upper] - data[lower]) * fraction;
}

export function decibelsToGain(decibels) {
  const value = Number(decibels);
  if (!Number.isFinite(value)) throw new Error('Decibel value must be finite.');
  return 10 ** (value / 20);
}

export function fadeGainAt(clip, clipPosition) {
  const duration = Math.max(0.01, Number(clip.duration) || 0.01);
  const position = clamp(Number(clipPosition) || 0, 0, duration);
  const fadeIn = Math.max(0, Number(clip.fadeIn) || 0);
  const fadeOut = Math.max(0, Number(clip.fadeOut) || 0);
  let multiplier = 1;
  if (fadeIn > 0) multiplier = Math.min(multiplier, position / fadeIn);
  if (fadeOut > 0) multiplier = Math.min(multiplier, (duration - position) / fadeOut);
  return clamp(multiplier, 0, 1);
}

export function monoPanGains(pan) {
  const normalized = clamp(Number(pan) || 0, -1, 1);
  const angle = (normalized + 1) * Math.PI / 4;
  return { left: Math.cos(angle), right: Math.sin(angle) };
}

export function stereoBalanceGains(pan) {
  const normalized = clamp(Number(pan) || 0, -1, 1);
  return normalized < 0
    ? { left: 1, right: 1 + normalized }
    : { left: 1 - normalized, right: 1 };
}

export function buildMixdownPlan(project, options = {}) {
  const settings = optionObject(options);
  const sampleRate = finiteOption(settings, 'sampleRate', 48_000, 'Mixdown sample rate');
  const bitDepth = finiteOption(settings, 'bitDepth', 24, 'Mixdown bit depth');
  if (!VALID_SAMPLE_RATES.has(sampleRate)) throw new Error('Mixdown sample rate must be 44100 or 48000 Hz.');
  if (!VALID_BIT_DEPTHS.has(bitDepth)) throw new Error('Mixdown bit depth must be 16 or 24-bit PCM.');
  const maxDurationSeconds = positiveOption(settings, 'maxDurationSeconds', DEFAULT_MAX_DURATION_SECONDS, 'Mixdown duration limit');
  const maxWorkingBytes = positiveOption(settings, 'maxWorkingBytes', DEFAULT_MAX_WORKING_BYTES, 'Mixdown memory limit');

  const tracks = Array.isArray(project?.tracks) ? project.tracks : [];
  const soloed = tracks.some((track) => track.solo);
  const items = [];
  for (const track of tracks) {
    if (track.mute || (soloed && !track.solo)) continue;
    for (const clip of track.clips || []) {
      const trackGain = Math.max(0, finiteProjectValue(track.gain, 1, 'track gain'));
      const clipGain = Math.max(0, finiteProjectValue(clip.gain, 1, 'clip gain'));
      const gain = trackGain * clipGain;
      if (!Number.isFinite(gain)) throw new Error('Mixdown combined clip gain is invalid.');
      // A mathematically silent item is not an audible source requirement and
      // must not lengthen the render or consume its memory budget.
      if (gain === 0) continue;
      if (typeof clip.assetHash !== 'string' || !clip.assetHash) throw new Error('Mixdown references an invalid source audio object.');
      const clipDuration = finiteProjectValue(clip.duration, 0.01, 'clip duration');
      if (clipDuration <= 0) throw new Error('Mixdown clip duration is invalid.');
      items.push({
        assetHash: clip.assetHash,
        trackId: track.id,
        clipId: clip.id,
        start: Math.max(0, finiteProjectValue(clip.start, 0, 'clip start')),
        offset: Math.max(0, finiteProjectValue(clip.offset, 0, 'clip offset')),
        duration: clipDuration,
        gain,
        pan: clamp(finiteProjectValue(track.pan, 0, 'track pan'), -1, 1),
        fadeIn: clamp(Math.max(0, finiteProjectValue(clip.fadeIn, 0, 'clip fade-in')), 0, clipDuration),
        fadeOut: clamp(Math.max(0, finiteProjectValue(clip.fadeOut, 0, 'clip fade-out')), 0, clipDuration),
      });
    }
  }
  if (!items.length) throw new Error('Mixdown has nothing audible to render.');

  // Muted tracks and non-solo tracks are not part of the rendered program.
  // Their clip endpoints must not allocate silent output or trip the duration
  // and memory guards for an otherwise small audible mix.
  const duration = items.reduce((maximum, item) => Math.max(maximum, item.start + item.duration), 0);
  if (!Number.isFinite(duration)) throw new Error('Mixdown project duration is invalid.');
  if (duration > maxDurationSeconds) {
    throw new Error(`Mixdown duration ${duration.toFixed(1)}s exceeds the ${maxDurationSeconds}s browser safety limit.`);
  }
  const frameCount = Math.max(1, Math.ceil(duration * sampleRate));
  const bytesPerSample = bitDepth / 8;
  const estimatedWorkingBytes = frameCount * 2 * Float32Array.BYTES_PER_ELEMENT + 44 + frameCount * 2 * bytesPerSample;
  if (estimatedWorkingBytes > maxWorkingBytes) {
    throw new Error(`Mixdown requires approximately ${(estimatedWorkingBytes / 1024 / 1024).toFixed(1)} MiB, above the ${(maxWorkingBytes / 1024 / 1024).toFixed(1)} MiB browser safety limit.`);
  }
  const dataBytes = frameCount * 2 * bytesPerSample;
  if (dataBytes > MAX_RIFF_DATA_BYTES) throw new Error('Rendered WAV would exceed the RIFF payload limit.');
  return { sampleRate, bitDepth, duration, frameCount, estimatedWorkingBytes, items };
}

function analyzeChannels(left, right) {
  let peak = 0;
  let clippedSamples = 0;
  for (let index = 0; index < left.length; index += 1) {
    if (!Number.isFinite(left[index]) || !Number.isFinite(right[index])) {
      throw new Error('Mixdown output contains a non-finite sample.');
    }
    const leftAbs = Math.abs(left[index]);
    const rightAbs = Math.abs(right[index]);
    peak = Math.max(peak, leftAbs, rightAbs);
    if (leftAbs > 1) clippedSamples += 1;
    if (rightAbs > 1) clippedSamples += 1;
  }
  return { peak, clippedSamples };
}

function scaleChannels(left, right, gain) {
  if (gain === 1) return;
  for (let index = 0; index < left.length; index += 1) {
    left[index] *= gain;
    right[index] *= gain;
  }
}

export function mixProjectToStereo(project, decodedAssets, options = {}) {
  const settings = optionObject(options);
  const plan = buildMixdownPlan(project, settings);
  const maxNormalizeGain = positiveOption(settings, 'maxNormalizeGain', 16, 'Mixdown normalization gain');
  const normalizeTargetDb = settings.normalizeTargetDb;
  const normalize = normalizeTargetDb !== null && normalizeTargetDb !== undefined;
  const targetDb = normalize ? finiteOption(settings, 'normalizeTargetDb', 0, 'Mixdown normalization target') : null;
  const left = new Float32Array(plan.frameCount);
  const right = new Float32Array(plan.frameCount);
  const missingAssets = new Set();

  for (const item of plan.items) {
    const buffer = decodedAsset(decodedAssets, item.assetHash);
    if (!buffer) {
      missingAssets.add(item.assetHash);
      continue;
    }
    const sourceRate = Number(buffer.sampleRate);
    const sourceLength = Number(buffer.length);
    const channels = buffer.numberOfChannels === undefined ? 1 : Number(buffer.numberOfChannels);
    if (!Number.isInteger(channels) || channels < 1 || channels > 2) {
      throw new Error(`Decoded source ${item.assetHash.slice(0, 12)} must contain one or two channels.`);
    }
    if (!Number.isFinite(sourceRate) || sourceRate <= 0 || !Number.isSafeInteger(sourceLength) || sourceLength <= 0) {
      throw new Error(`Decoded source ${item.assetHash.slice(0, 12)} is invalid.`);
    }
    const sourceLeft = channelData(buffer, 0);
    const sourceRight = channels === 2 ? channelData(buffer, 1) : sourceLeft;
    if (!sourceLeft || !sourceRight || sourceLeft.length !== sourceLength || sourceRight.length !== sourceLength) {
      throw new Error(`Decoded source ${item.assetHash.slice(0, 12)} channel data is invalid.`);
    }
    if (!hasFiniteSamples(sourceLeft) || !hasFiniteSamples(sourceRight)) {
      throw new Error(`Decoded source ${item.assetHash.slice(0, 12)} channel data contains a non-finite sample.`);
    }
    const panGains = channels === 2 ? stereoBalanceGains(item.pan) : monoPanGains(item.pan);
    const firstFrame = Math.max(0, Math.floor(item.start * plan.sampleRate));
    const lastFrame = Math.min(plan.frameCount, Math.ceil((item.start + item.duration) * plan.sampleRate));
    for (let outputFrame = firstFrame; outputFrame < lastFrame; outputFrame += 1) {
      const timelineTime = outputFrame / plan.sampleRate;
      const clipPosition = timelineTime - item.start;
      if (clipPosition < 0 || clipPosition >= item.duration) continue;
      const sourcePosition = (item.offset + clipPosition) * sourceRate;
      if (sourcePosition < 0 || sourcePosition >= sourceLength) continue;
      const envelope = fadeGainAt(item, clipPosition) * item.gain;
      const leftSample = sampleLinear(sourceLeft, sourcePosition);
      const rightSample = sampleLinear(sourceRight, sourcePosition);
      const nextLeft = left[outputFrame] + leftSample * envelope * panGains.left;
      const nextRight = right[outputFrame] + rightSample * envelope * panGains.right;
      if (!Number.isFinite(nextLeft) || !Number.isFinite(nextRight)) {
        throw new Error('Mixdown produced a non-finite sample.');
      }
      left[outputFrame] = nextLeft;
      right[outputFrame] = nextRight;
    }
  }

  if (missingAssets.size) {
    throw new Error(`Mixdown cannot continue because ${missingAssets.size} source audio object(s) are missing.`);
  }

  const before = analyzeChannels(left, right);
  let normalizationGain = 1;
  if (normalize) {
    const target = decibelsToGain(clamp(targetDb, -24, 0));
    const maxBoost = Math.max(1, maxNormalizeGain);
    if (before.peak > 0) normalizationGain = Math.min(maxBoost, target / before.peak);
    scaleChannels(left, right, normalizationGain);
  }
  const after = analyzeChannels(left, right);
  return {
    left,
    right,
    sampleRate: plan.sampleRate,
    bitDepth: plan.bitDepth,
    duration: plan.frameCount / plan.sampleRate,
    frameCount: plan.frameCount,
    estimatedWorkingBytes: plan.estimatedWorkingBytes,
    stats: {
      preNormalizePeak: before.peak,
      preNormalizeClippedSamples: before.clippedSamples,
      normalizationGain,
      outputPeak: after.peak,
      outputClippedSamples: after.clippedSamples,
    },
  };
}

function writeAscii(view, offset, text) {
  for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
}

function pcmInteger(sample, bitDepth) {
  if (!Number.isFinite(sample)) throw new Error('WAV encoding requires finite PCM samples.');
  const clamped = clamp(sample, -1, 1);
  if (bitDepth === 16) return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  return clamped < 0 ? Math.round(clamped * 0x800000) : Math.round(clamped * 0x7fffff);
}

export function encodeStereoPcmWav(left, right, options = {}) {
  if (!(left instanceof Float32Array) || !(right instanceof Float32Array) || left.length !== right.length) {
    throw new Error('WAV encoding requires equal-length Float32 stereo channels.');
  }
  const settings = optionObject(options);
  const sampleRate = finiteOption(settings, 'sampleRate', 48_000, 'WAV sample rate');
  const bitDepth = finiteOption(settings, 'bitDepth', 24, 'WAV bit depth');
  if (!VALID_SAMPLE_RATES.has(sampleRate)) throw new Error('WAV sample rate must be 44100 or 48000 Hz.');
  if (!VALID_BIT_DEPTHS.has(bitDepth)) throw new Error('WAV bit depth must be 16 or 24.');
  assertFiniteStereoChannel(left, 'left');
  assertFiniteStereoChannel(right, 'right');
  const bytesPerSample = bitDepth / 8;
  const blockAlign = 2 * bytesPerSample;
  const dataSize = left.length * blockAlign;
  if (dataSize > MAX_RIFF_DATA_BYTES) throw new Error('Rendered WAV exceeds the RIFF size limit.');
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let frame = 0; frame < left.length; frame += 1) {
    for (const sample of [left[frame], right[frame]]) {
      const value = pcmInteger(sample, bitDepth);
      if (bitDepth === 16) {
        view.setInt16(offset, value, true);
        offset += 2;
      } else {
        const packed = value < 0 ? value + 0x1000000 : value;
        view.setUint8(offset, packed & 0xff);
        view.setUint8(offset + 1, (packed >>> 8) & 0xff);
        view.setUint8(offset + 2, (packed >>> 16) & 0xff);
        offset += 3;
      }
    }
  }
  return new Uint8Array(buffer);
}

export function inspectPcmWavHeader(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.byteLength < 44) throw new Error('WAV data is too short.');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const text = (offset, length) => String.fromCharCode(...data.subarray(offset, offset + length));
  return {
    riff: text(0, 4),
    wave: text(8, 4),
    format: view.getUint16(20, true),
    channels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    byteRate: view.getUint32(28, true),
    blockAlign: view.getUint16(32, true),
    bitDepth: view.getUint16(34, true),
    dataBytes: view.getUint32(40, true),
  };
}

export function renderProjectToWav(project, decodedAssets, options = {}) {
  const mixed = mixProjectToStereo(project, decodedAssets, options);
  const bytes = encodeStereoPcmWav(mixed.left, mixed.right, mixed);
  return { bytes, ...mixed };
}
