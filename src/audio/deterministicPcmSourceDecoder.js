import { decodePcmWav } from './pcmWavDecoder.js';

/**
 * Load and decode only the native-rate PCM subset that the deterministic
 * renderer promises to support. This path intentionally never constructs an
 * AudioContext, so output bytes cannot vary with an output-device rate.
 */
export async function decodeDeterministicPcmSources(hashes, loadAsset) {
  if (typeof loadAsset !== 'function') throw new Error('A source loader is required for deterministic WAV export.');
  const decoded = new Map();
  for (const hash of hashes) {
    const blob = await loadAsset(hash);
    if (!blob) throw new Error(`Source ${String(hash).slice(0, 12)} is missing.`);
    if (typeof blob.arrayBuffer !== 'function') {
      throw new Error(`Source ${String(hash).slice(0, 12)} cannot provide deterministic PCM bytes.`);
    }
    try {
      decoded.set(hash, decodePcmWav(await blob.arrayBuffer()));
    } catch (error) {
      throw new Error(`Deterministic WAV export supports RIFF PCM 16/24-bit mono/stereo sources at 44100 or 48000 Hz. Source ${String(hash).slice(0, 12)} cannot be rendered: ${error.message}`);
    }
  }
  return decoded;
}
