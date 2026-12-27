import { getAssetBlob, sha256Blob } from '../storage/indexedDb.js';

export async function sha256File(file) {
  return sha256Blob(file);
}

export function microphoneErrorMessage(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return 'Microphone permission was denied. Allow microphone access in browser settings and try again.';
  }
  if (error?.name === 'NotFoundError' || error?.name === 'DevicesNotFoundError') {
    return 'No microphone device is available. Connect or enable a microphone and try again.';
  }
  return `Microphone recording could not start: ${error?.message || 'Unknown microphone error'}`;
}

export function createPlaybackPlan(project, fromSeconds = 0) {
  const from = Math.max(0, Number(fromSeconds) || 0);
  const soloed = project.tracks.some((track) => track.solo);
  const plan = [];
  for (const track of project.tracks) {
    if (track.mute || (soloed && !track.solo)) continue;
    for (const clip of track.clips) {
      const clipStart = Number(clip.start || 0);
      const clipDuration = Number(clip.duration || 0);
      if (clipStart + clipDuration <= from) continue;
      const lateBy = Math.max(0, from - clipStart);
      const remaining = clipDuration - lateBy;
      if (remaining <= 0) continue;
      plan.push({
        assetHash: clip.assetHash,
        clipId: clip.id,
        timelineDelay: Math.max(0, clipStart - from),
        sourceOffset: Number(clip.offset || 0) + lateBy,
        requestedDuration: remaining,
        clipDuration,
        clipPosition: lateBy,
        gain: Number(track.gain ?? 1) * Number(clip.gain ?? 1),
        pan: Number(track.pan ?? 0),
        fadeIn: Math.max(0, Number(clip.fadeIn) || 0),
        fadeOut: Math.max(0, Number(clip.fadeOut) || 0),
      });
    }
  }
  return plan;
}

export function envelopeGainAt(item, clipPosition) {
  let multiplier = 1;
  if (item.fadeIn > 0) multiplier = Math.min(multiplier, Math.max(0, clipPosition / item.fadeIn));
  if (item.fadeOut > 0) {
    multiplier = Math.min(multiplier, Math.max(0, (item.clipDuration - clipPosition) / item.fadeOut));
  }
  return item.gain * multiplier;
}

export function scheduleGainEnvelope(audioParam, item, when, remaining) {
  const start = item.clipPosition;
  const end = start + remaining;
  audioParam.cancelScheduledValues?.(when);
  audioParam.setValueAtTime(envelopeGainAt(item, start), when);
  const points = [item.fadeIn, item.clipDuration - item.fadeOut, end]
    .filter((point) => point > start && point <= end)
    .sort((a, b) => a - b);
  for (const point of [...new Set(points)]) {
    audioParam.linearRampToValueAtTime(envelopeGainAt(item, point), when + point - start);
  }
}

export class AudioEngine {
  constructor(options = {}) {
    this.context = null;
    this.bufferCache = new Map();
    this.activeSources = [];
    this.stopTimer = null;
    this.playbackGeneration = 0;
    this.startedAt = 0;
    this.playFrom = 0;
    this.isPlaying = false;
    this.loadAsset = options.loadAsset || getAssetBlob;
    this.contextFactory = options.contextFactory || (() => new AudioContext());
    this.scheduleLead = Number(options.scheduleLead ?? 0.08);
  }

  ensureContext() {
    if (!this.context) this.context = this.contextFactory();
    return this.context;
  }

  async decodeBlob(hash, blob) {
    if (this.bufferCache.has(hash)) return this.bufferCache.get(hash);
    const context = this.ensureContext();
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    this.bufferCache.set(hash, buffer);
    return buffer;
  }

  async analyzeFile(file, peakCount = 96) {
    const context = this.ensureContext();
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    const channel = buffer.getChannelData(0);
    const block = Math.max(1, Math.floor(channel.length / peakCount));
    const peaks = [];
    for (let index = 0; index < peakCount; index += 1) {
      const start = index * block;
      const end = Math.min(channel.length, start + block);
      let max = 0;
      for (let sample = start; sample < end; sample += 1) max = Math.max(max, Math.abs(channel[sample]));
      peaks.push(Number(max.toFixed(4)));
    }
    return { duration: buffer.duration, peaks };
  }

  async play(project, fromSeconds = 0, onEnded = () => {}) {
    this.stop();
    const generation = this.playbackGeneration;
    const context = this.ensureContext();
    if (context.state === 'suspended') await context.resume();
    const plan = createPlaybackPlan(project, fromSeconds);
    const missingAssets = [];
    const prepared = (
      await Promise.all(
        plan.map(async (item) => {
          const blob = await this.loadAsset(item.assetHash);
          if (!blob) {
            missingAssets.push(item.assetHash);
            return null;
          }
          const buffer = await this.decodeBlob(item.assetHash, blob);
          return { item, buffer };
        }),
      )
    ).filter(Boolean);

    if (generation !== this.playbackGeneration) {
      return { scheduledSources: 0, missingAssets: [], cancelled: true };
    }
    // Choose the shared start only after every source is decoded. This is what makes
    // the first playback aligned as well as later cache-warmed playback.
    const playbackStart = context.currentTime + this.scheduleLead;
    let latestEnd = playbackStart;
    for (const { item, buffer } of prepared) {
      const source = context.createBufferSource();
      source.buffer = buffer;
      const gain = context.createGain();
      const pan = context.createStereoPanner();
      pan.pan.value = item.pan;
      source.connect(gain).connect(pan).connect(context.destination);
      const when = playbackStart + item.timelineDelay;
      const remaining = Math.min(item.requestedDuration, Math.max(0, buffer.duration - item.sourceOffset));
      if (remaining <= 0) continue;
      scheduleGainEnvelope(gain.gain, item, when, remaining);
      source.start(when, item.sourceOffset, remaining);
      this.activeSources.push(source);
      latestEnd = Math.max(latestEnd, when + remaining);
    }

    this.isPlaying = true;
    this.startedAt = playbackStart;
    this.playFrom = Math.max(0, Number(fromSeconds) || 0);
    const waitMs = Math.max(10, (latestEnd - context.currentTime) * 1000 + 30);
    this.stopTimer = setTimeout(() => {
      if (generation !== this.playbackGeneration) return;
      this.isPlaying = false;
      this.activeSources = [];
      onEnded();
    }, waitMs);
    return { scheduledSources: prepared.length, missingAssets: [...new Set(missingAssets)] };
  }

  stop() {
    ++this.playbackGeneration;
    for (const source of this.activeSources) {
      try {
        source.stop();
      } catch {}
    }
    this.activeSources = [];
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = null;
    this.isPlaying = false;
  }

  currentTime() {
    if (!this.isPlaying || !this.context) return this.playFrom;
    return Math.max(this.playFrom, this.playFrom + (this.context.currentTime - this.startedAt));
  }
}
