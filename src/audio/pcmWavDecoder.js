const SUPPORTED_SAMPLE_RATES = new Set([44_100, 48_000]);
const SUPPORTED_BIT_DEPTHS = new Set([16, 24]);

function fail(message) {
  throw new Error(`Deterministic PCM WAV decode failed: ${message}`);
}

function asBytes(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  fail('source bytes must be an ArrayBuffer or typed-array view.');
}

function ascii(bytes, offset, length) {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function signed24(view, offset) {
  let value = view.getUint8(offset) | (view.getUint8(offset + 1) << 8) | (view.getUint8(offset + 2) << 16);
  if (value & 0x800000) value |= 0xff000000;
  return value;
}

/**
 * Decode the deterministic Audacity import/export subset without consulting a
 * browser audio device. The returned shape deliberately matches the subset of
 * AudioBuffer consumed by the offline renderer.
 */
export function decodePcmWav(input) {
  const bytes = asBytes(input);
  if (bytes.byteLength < 12) fail('RIFF header is truncated.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') {
    fail('source is not a RIFF/WAVE file.');
  }

  const riffEnd = 8 + view.getUint32(4, true);
  if (riffEnd !== bytes.byteLength) fail('RIFF size does not match the source bytes.');

  let format = null;
  let data = null;
  let offset = 12;
  while (offset < riffEnd) {
    if (offset + 8 > riffEnd) fail('chunk header is truncated.');
    const id = ascii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + size;
    if (end > riffEnd) fail(`chunk ${id} exceeds the RIFF boundary.`);
    const next = end + (size % 2);
    if (next > riffEnd) fail(`chunk ${id} has invalid padding.`);

    if (id === 'fmt ') {
      if (format) fail('multiple fmt chunks are not supported.');
      if (size < 16) fail('fmt chunk is truncated.');
      format = {
        code: view.getUint16(start, true),
        channels: view.getUint16(start + 2, true),
        sampleRate: view.getUint32(start + 4, true),
        byteRate: view.getUint32(start + 8, true),
        blockAlign: view.getUint16(start + 12, true),
        bitDepth: view.getUint16(start + 14, true),
      };
    } else if (id === 'data') {
      if (data) fail('multiple data chunks are not supported.');
      data = { start, size };
    }
    offset = next;
  }

  if (!format) fail('fmt chunk is missing.');
  if (!data) fail('data chunk is missing.');
  if (format.code !== 1) fail(`PCM format code 1 is required; received ${format.code}.`);
  if (!SUPPORTED_SAMPLE_RATES.has(format.sampleRate)) {
    fail(`sample rate ${format.sampleRate} Hz is unsupported; use 44100 or 48000 Hz PCM.`);
  }
  if (![1, 2].includes(format.channels)) fail(`channel count ${format.channels} is unsupported; use mono or stereo.`);
  if (!SUPPORTED_BIT_DEPTHS.has(format.bitDepth)) {
    fail(`bit depth ${format.bitDepth} is unsupported; use signed 16-bit or 24-bit PCM.`);
  }

  const bytesPerSample = format.bitDepth / 8;
  const expectedBlockAlign = format.channels * bytesPerSample;
  if (format.blockAlign !== expectedBlockAlign) fail('fmt block alignment is invalid.');
  if (format.byteRate !== format.sampleRate * format.blockAlign) fail('fmt byte rate is invalid.');
  if (data.size % format.blockAlign !== 0) fail('data chunk is not aligned to complete PCM frames.');

  const length = data.size / format.blockAlign;
  const channels = Array.from({ length: format.channels }, () => new Float32Array(length));
  let cursor = data.start;
  for (let frame = 0; frame < length; frame += 1) {
    for (let channel = 0; channel < format.channels; channel += 1) {
      channels[channel][frame] = format.bitDepth === 16
        ? view.getInt16(cursor, true) / 0x8000
        : signed24(view, cursor) / 0x800000;
      cursor += bytesPerSample;
    }
  }

  return {
    sampleRate: format.sampleRate,
    length,
    numberOfChannels: format.channels,
    getChannelData(index) {
      if (!Number.isInteger(index) || index < 0 || index >= channels.length) {
        throw new RangeError(`PCM WAV channel ${index} is out of range.`);
      }
      return channels[index];
    },
  };
}
