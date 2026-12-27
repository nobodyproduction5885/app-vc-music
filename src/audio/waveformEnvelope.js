// Pure, bounded runtime waveform summaries. No source bytes or derived arrays are
// written into the repository, so existing portable history remains unchanged.
const HARD_BIN_LIMIT = 8192;

export function summarizeAudioBuffer(buffer, requestedBins = HARD_BIN_LIMIT) {
  const frames = Number(buffer?.length);
  const duration = Number(buffer?.duration);
  const channelCount = Math.min(2, Number(buffer?.numberOfChannels) || 0);
  if (!Number.isSafeInteger(frames) || frames < 1 || !Number.isFinite(duration) || duration <= 0
      || !Number.isInteger(channelCount) || channelCount < 1
      || typeof buffer.getChannelData !== 'function') {
    throw new Error('Cannot summarize an invalid audio buffer.');
  }
  const bins = Math.min(frames, HARD_BIN_LIMIT, Math.max(1, Math.floor(Number(requestedBins) || 1)));
  const channels = [];
  for (let channelIndex = 0; channelIndex < channelCount; channelIndex += 1) {
    const input = buffer.getChannelData(channelIndex);
    if (!input || input.length < frames) throw new Error('Audio channel frames are missing.');
    const min = new Float32Array(bins);
    const max = new Float32Array(bins);
    for (let bin = 0; bin < bins; bin += 1) {
      const start = Math.floor(bin * frames / bins);
      const end = Math.max(start + 1, Math.floor((bin + 1) * frames / bins));
      let low = 0;
      let high = 0;
      for (let frame = start; frame < end; frame += 1) {
        const sample = Number.isFinite(input[frame]) ? input[frame] : 0;
        if (sample < low) low = sample;
        if (sample > high) high = sample;
      }
      min[bin] = low;
      max[bin] = high;
    }
    channels.push({ min, max });
  }
  return { duration, bins, channels };
}

// Map each displayed clip column onto the corresponding SOURCE region, not
// the full asset. This prevents a trim/split from displaying the wrong audio.
export function sampleClipEnvelope(summary, offset, duration, requestedColumns) {
  const sourceDuration = Number(summary?.duration);
  const binCount = Number(summary?.bins);
  const channelCount = summary?.channels?.length ?? 0;
  if (!Number.isFinite(sourceDuration) || sourceDuration <= 0
      || !Number.isSafeInteger(binCount) || binCount < 1 || channelCount < 1
      || !Number.isFinite(offset) || !Number.isFinite(duration)
      || !Number.isFinite(requestedColumns) || requestedColumns < 1) {
    throw new Error('Cannot sample invalid waveform coordinates.');
  }
  const columns = Math.min(4096, Math.max(1, Math.floor(requestedColumns)));
  const sourceStart = Math.max(0, Math.min(sourceDuration, offset));
  const sourceEnd = Math.max(sourceStart, Math.min(sourceDuration, offset + Math.max(0, duration)));
  const slices = summary.channels.map(() => ({ min: new Float32Array(columns), max: new Float32Array(columns) }));
  for (let x = 0; x < columns; x += 1) {
    const binStart = Math.max(0, Math.min(binCount - 1,
      Math.floor((sourceStart + (sourceEnd - sourceStart) * x / columns) / sourceDuration * binCount)));
    const binEnd = Math.min(binCount, Math.max(binStart + 1,
      Math.ceil((sourceStart + (sourceEnd - sourceStart) * (x + 1) / columns) / sourceDuration * binCount)));
    for (let channelIndex = 0; channelIndex < channelCount; channelIndex += 1) {
      const input = summary.channels[channelIndex];
      let low = 0;
      let high = 0;
      for (let i = binStart; i < binEnd; i += 1) {
        if (input.min[i] < low) low = input.min[i];
        if (input.max[i] > high) high = input.max[i];
      }
      slices[channelIndex].min[x] = low;
      slices[channelIndex].max[x] = high;
    }
  }
  return { columns, channels: slices };
}
