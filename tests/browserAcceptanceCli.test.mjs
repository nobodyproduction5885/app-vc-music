import test from 'node:test';
import { shutdownAcceptanceBrowser } from '../scripts/browser-acceptance-cleanup.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const executable = fileURLToPath(new URL('../scripts/accept-browser.mjs', import.meta.url));
const code = await readFile(executable, 'utf8');

function invalidArgs(args) {
  const result = spawnSync(process.execPath, [executable, ...args], { encoding: 'utf8', windowsHide: true });
  assert.notEqual(result.status, 0, 'CLI must refuse invalid input before any browser launch');
  return result.stderr;
}

test('browser acceptance refuses missing, relative and unknown source arguments', () => {
  assert.match(invalidArgs([]), /--stem-dir|Node 22/);
  assert.match(invalidArgs(['--stem-dir', 'relative']), /absolute path/);
  assert.match(invalidArgs(['--unknown', '/tmp']), /Usage/);
});

test('browser runner owns an isolated origin and verifies source and audio identities', () => {
  assert.match(code, /startServer\(\{ port: 0 \}\)/);
  assert.match(code, /checkLocalServer\(/);
  assert.match(code, /DOM\.setFileInputFiles/);
  assert.match(code, /stem-import-replace/);
  assert.match(code, /IMPORT_CANCEL_NO_MUTATION/);
  assert.match(code, /REAL_WAV_STEM_UI_IMPORT_AND_HASHES/);
  assert.match(code, /INDEPENDENT_ORIGIN_RESTORE_RELOAD_ASSET_HASH/);
  assert.match(code, /SOURCE_POSTCONDITION/);
  assert.match(code, /manualAudibleAcceptance:'NOT_RUN'/);
});

test('script never targets the established user browser profile or server port', () => {
  assert.match(code, /mkdtemp\(/);
  assert.match(code, /--remote-debugging-port=0/);
  assert.match(code, /--user-data-dir=/);
  assert.doesNotMatch(code, /'5189'/);
  assert.doesNotMatch(code, /'5173'/);
});

test('single-audio mode requires one absolute WAV and an explicit source hash', () => {
  const absolute = join(tmpdir(), 'selected.wav');
  assert.match(invalidArgs(['--audio-file', 'relative.wav']), /absolute path/);
  assert.match(invalidArgs(['--audio-file', absolute]), /requires --expected-sha256/);
  assert.match(invalidArgs(['--audio-file', absolute, '--expected-sha256', 'bad']), /64 hex/);
  assert.match(invalidArgs(['--stem-dir', tmpdir(), '--audio-file', absolute]), /exactly one/);
  assert.match(invalidArgs(['--stem-dir', tmpdir(), '--expected-sha256', '0'.repeat(64)]), /only supported with --audio-file/);
});

function pcmFixture() {
  const bytes = Buffer.alloc(44 + 96);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(96000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(96, 40);
  bytes.writeInt16LE(1000, 44);
  return bytes;
}

test('one real file is accepted only by audio mode and its hash must match before browser launch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vcmusic-input-contract-'));
  try {
    const audio = join(directory, 'single.wav');
    const bytes = pcmFixture();
    await writeFile(audio, bytes);
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.match(invalidArgs(['--stem-dir', directory]), /2–16 WAVs/);
    assert.match(invalidArgs(['--audio-file', audio, '--expected-sha256', '0'.repeat(64)]), /differs from the expected approved source/);
    // A nonexistent explicit browser proves input admission without launching any browser or server.
    assert.match(invalidArgs(['--audio-file', audio, '--expected-sha256', digest,
      '--browser', join(directory, 'not-installed.exe')]), /Browser executable not found/);
    assert.deepEqual(await readFile(audio), bytes);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('single-audio mode rejects truncated and malformed PCM before browser launch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vcmusic-invalid-pcm-'));
  try {
    const audio = join(directory, 'invalid.wav');
    for (const bytes of [Buffer.from('RIFF'), (() => { const b = pcmFixture(); b.writeUInt32LE(1, 28); return b; })()]) {
      await writeFile(audio, bytes);
      const digest = createHash('sha256').update(bytes).digest('hex');
      assert.match(invalidArgs(['--audio-file', audio, '--expected-sha256', digest]), /supported canonical RIFF|invalid PCM/);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('cleanup closes a live CDP browser even after its launch process has exited', async () => {
  const launcher = { exitCode: 0 };
  let browserAlive = true;
  let requested = false;
  const result = await shutdownAcceptanceBrowser({
    requestClose: async () => { assert.equal(launcher.exitCode, 0); requested = true; browserAlive = false; },
    waitForEndpointClosed: async () => { assert.ok(requested); assert.equal(browserAlive, false); },
  });
  assert.deepEqual(result, { endpointClosed: true, closeRequestError: null });
});

test('cleanup requires endpoint closure even when Browser.close returns or disconnects', async () => {
  await assert.rejects(shutdownAcceptanceBrowser({
    requestClose: async () => {},
    waitForEndpointClosed: async () => { throw new Error('browser still alive'); },
  }), /browser still alive/);
  const result = await shutdownAcceptanceBrowser({
    requestClose: async () => { throw new Error('disconnected before reply'); },
    waitForEndpointClosed: async () => {},
  });
  assert.equal(result.endpointClosed, true);
  assert.equal(result.closeRequestError, 'disconnected before reply');
});
