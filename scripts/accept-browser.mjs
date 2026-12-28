import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shutdownAcceptanceBrowser } from './browser-acceptance-cleanup.mjs';

// Requires Node 22+ for the built-in WebSocket, without adding a browser dependency to the app.
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { startServer } = await import('./dev-server.mjs');
const { checkLocalServer } = await import('./check-local-server.mjs');
const flags = {};
const usage = 'Usage: npm run accept:browser -- (--stem-dir ABSOLUTE_DIR | --audio-file ABSOLUTE_WAV --expected-sha256 HEX) [--browser ABSOLUTE_EXE] [--out NEW_ABSOLUTE_DIR]';
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const flag = argv[i];
  if (!['--stem-dir', '--audio-file', '--expected-sha256', '--browser', '--out'].includes(flag) || !argv[i + 1] || flags[flag]) {
    throw new Error(usage);
  }
  if (flag === '--expected-sha256') {
    if (!/^[a-f0-9]{64}$/i.test(argv[i + 1])) throw new Error('Expected SHA-256 must contain exactly 64 hex characters.');
    flags[flag] = argv[i + 1].toLowerCase();
    continue;
  }
  if (!isAbsolute(argv[i + 1])) throw new Error(`${flag} must be an absolute path.`);
  flags[flag] = resolve(argv[i + 1]);
}
if (typeof WebSocket !== 'function' || Number(process.versions.node.split('.')[0]) < 22) {
  throw new Error('Acceptance requires Node 22+; VC Music application itself supports Node 20+.');
}
const stemDir = flags['--stem-dir'];
const audioFile = flags['--audio-file'];
if (Boolean(stemDir) === Boolean(audioFile)) throw new Error('Select exactly one of --stem-dir or --audio-file. ' + usage);
if (audioFile && !flags['--expected-sha256']) throw new Error('--audio-file requires --expected-sha256 from the selected source approval.');
if (stemDir && flags['--expected-sha256']) throw new Error('--expected-sha256 is only supported with --audio-file.');
if (audioFile && !/\.wav$/i.test(audioFile)) throw new Error('--audio-file must select one WAV file.');
const inputs = audioFile ? [basename(audioFile)] : (await readdir(stemDir, { withFileTypes: true }))
  .filter((item) => item.isFile() && /\.wav$/i.test(item.name))
  .map((item) => item.name).sort();
if (!audioFile && (inputs.length < 2 || inputs.length > 16)) throw new Error('Expected 2–16 WAVs directly inside the selected stem folder.');
const stems = [];
let totalBytes = 0;
for (const name of inputs) {
  const path = audioFile || join(stemDir, name);
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('Selected WAV is not an ordinary file.');
  totalBytes += info.size;
  if (totalBytes > 128 * 1024 * 1024) throw new Error('Selected WAV input exceeds bounded 128 MiB memory allowance.');
  const bytes = await readFile(path);
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE'
      || bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.readUInt16LE(20) !== 1
      || ![44100, 48000].includes(bytes.readUInt32LE(24))
      || ![16, 24].includes(bytes.readUInt16LE(34))
      || ![1, 2].includes(bytes.readUInt16LE(22))
      || bytes.toString('ascii',12,16) !== 'fmt ' || bytes.readUInt32LE(16) !== 16
      || bytes.toString('ascii',36,40) !== 'data'
      || bytes.readUInt32LE(40) !== bytes.length - 44
      || bytes.readUInt16LE(32) !== bytes.readUInt16LE(22) * bytes.readUInt16LE(34)/8) {
    throw new Error('A selected WAV is not a supported canonical RIFF signed-PCM source.');
  }
  const frames = (bytes.length - 44) / (bytes.readUInt16LE(22) * bytes.readUInt16LE(34) / 8);
  if (!Number.isSafeInteger(frames) || frames <= 0 || bytes.readUInt32LE(28) !== bytes.readUInt32LE(24) * bytes.readUInt16LE(32)) {
    throw new Error('Selected WAV has invalid PCM frames or byte rate.');
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (audioFile && sha256 !== flags['--expected-sha256']) throw new Error('Selected audio SHA-256 differs from the expected approved source.');
  stems.push({ path, name, bytes: bytes.length, sampleRate: bytes.readUInt32LE(24), frames,
    channels: bytes.readUInt16LE(22), bitDepth: bytes.readUInt16LE(34), sha256 });
}
if (stems.some((x) => x.sampleRate !== stems[0].sampleRate || x.frames !== stems[0].frames)) {
  throw new Error('Stem frame lengths/sample rates are not aligned.');
}
const readGit = (...args) => {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`Git source preflight failed: ${args[0]}`);
  return r.stdout.trim();
};
const expectedHead = readGit('rev-parse', 'HEAD');
const branch = readGit('branch', '--show-current');
if (!branch || readGit('status', '--porcelain=v1', '--untracked-files=all')) throw new Error('Expected a clean named VC Music branch.');
if (!/^(https:\/\/github\.com\/nobodyproduction5885\/app-vc-music(?:\.git)?|git@github\.com:nobodyproduction5885\/app-vc-music\.git)$/i.test(readGit('remote','get-url','origin'))) {
  throw new Error('Unexpected VC Music source remote.');
}
const browserDefaults = process.platform === 'win32' ? [
  process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  process.env.ProgramFiles && join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
] : ['/usr/bin/chromium', '/usr/bin/chromium-browser'];
const edgePath = flags['--browser'] || browserDefaults.find((p) => p && existsSync(p));
if (!edgePath || !existsSync(edgePath)) throw new Error('Browser executable not found; specify --browser ABSOLUTE_EXE.');
const reportRoot = join(homedir(), 'Documents', 'development-evidence', 'app-vc-music', 'browser-acceptance');
const output = flags['--out'] || join(reportRoot, new Date().toISOString().replace(/[:.]/g,'-') + '-' + randomBytes(4).toString('hex'));
const part = relative(repo, output);
if (!part || (part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part))) {
  throw new Error('Acceptance evidence must be outside Git.');
}
if (existsSync(output)) throw new Error('Evidence directory already exists; choose a new path.');
await mkdir(dirname(output), { recursive: true });
await mkdir(output);
const downloads = join(output, 'downloads');
await mkdir(downloads);
const reportPath = join(output, 'report.json');
const profile = await mkdtemp(join(tmpdir(), 'vcmusic-owned-edge-'));
const servers = [];
let edge = null;
let ws = null;
let serial = 0;
const pending = new Map();
const browserErrors = [];
const audioContexts = new Map();
const audioNodes = [];
const evidence = { profile, browserExecutable: edgePath, mode: audioFile ? 'single-audio' : 'aligned-stems', origins: [], playback: null,
  savedCommitId: null, backup: null, restore: null, cleanup: {} };
let summary = null;
let debugPort = null;
const gates = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (condition, msg) => { if (!condition) throw new Error(msg); };
const pass = (name) => { gates.push(name); console.log('PASS: ' + name); };
async function eventually(probe, label, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < until) {
    try {
      const result = await probe();
      if (result) return result;
    } catch (error) { last = error; }
    await delay(150);
  }
  throw new Error('Timed out: ' + label + (last ? ' [' + last.message + ']' : ''));
}
async function cd(method, params = {}, timeoutMs = 25000) {
  const id = ++serial;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evalPage(expression) {
  const response = await cd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (response.exceptionDetails) {
    throw new Error('Browser evaluation: ' + (response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'exception').slice(0,350));
  }
  return response.result?.value;
}
async function ready(url) {
  await cd('Page.navigate', { url });
  await eventually(async () => await evalPage("Boolean(document.querySelector('#project-name') && document.querySelector('#open-version-lab'))"), 'editor ready');
}
async function state() {
  return await evalPage(`(async () => { const m = await import('/src/storage/indexedDb.js'); const r = await m.loadRepository();
    if (!r) return null;
    const clips = r.working.tracks.flatMap(t=>t.clips);
    return {id:r.id,head:r.head,bpm:r.working.bpm,revision:r.revision,clipCount:clips.length,
      assetCount:Object.keys(r.working.assets).length,assetHashes:Object.keys(r.working.assets),
      trackCount:r.working.tracks.length,allAligned:clips.every(c=>c.start===0),
      commitCount:Object.keys(r.commits).length, releaseCount:Object.keys(r.releases||{}).length}; })()`);
}
async function repository() {
  return await evalPage("(async () => { const m = await import('/src/storage/indexedDb.js'); return m.loadRepository(); })()");
}
function sameValue(left, right) {
  const canonical = value => value && typeof value === 'object'
    ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
    : value;
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}
async function setInputFiles(selector, files) {
  const { root } = await cd('DOM.getDocument', { depth: 1 });
  const { nodeId } = await cd('DOM.querySelector', { nodeId: root.nodeId, selector });
  assert(nodeId > 0, 'Missing input ' + selector);
  await cd('DOM.setFileInputFiles', { nodeId, files });
}
async function verifyStoredSources() {
  const results = await evalPage(`(async () => {
    const storage = await import('/src/storage/indexedDb.js');
    const { decodePcmWav } = await import('/src/audio/pcmWavDecoder.js');
    const results = [];
    for (const source of ${JSON.stringify(stems)}) {
      const blob = await storage.getAssetBlob(source.sha256);
      if (!blob) throw new Error('Missing source Blob');
      const bytes = await blob.arrayBuffer();
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2,'0')).join('');
      const decoded = decodePcmWav(bytes);
      results.push({ sha256: digest, bytes: bytes.byteLength, sampleRate: decoded.sampleRate,
        channels: decoded.numberOfChannels, frames: decoded.length, bitDepth: new DataView(bytes).getUint16(34, true) });
    }
    return results;
  })()`);
  assert(results.length === stems.length && results.every((value, index) => {
    const source = stems[index];
    return ['sha256','bytes','sampleRate','channels','frames','bitDepth'].every(key => value[key] === source[key]);
  }), 'Stored source bytes or native PCM decode changed');
  return results;
}
async function downloadFile(extension) {
  return await eventually(async () => {
    const names = await readdir(downloads);
    const name = names.find(n => n.endsWith(extension) && !names.some(v => v === n + '.crdownload'));
    if (!name) return null;
    const bytes = await readFile(join(downloads, name));
    return bytes.length > 44 ? { name, bytes } : null;
  }, 'download ' + extension, 18000);
}
async function verifyWav(bytes) {
  assert(bytes.subarray(0,4).toString('ascii') === 'RIFF' && bytes.subarray(8,12).toString('ascii') === 'WAVE','WAV RIFF signature');
  assert(bytes.readUInt32LE(4) + 8 === bytes.length, 'WAV RIFF byte length');
  assert(bytes.readUInt16LE(22) === 2, 'WAV stereo channels');
  assert(bytes.readUInt32LE(24) === 48000, 'WAV sample rate');
  assert(bytes.readUInt16LE(34) === 24, 'WAV PCM depth');
  assert(bytes.length > 3000 && bytes.subarray(44).some(x=>x!==0), 'WAV has non-silent PCM payload');
}
try {
  servers.push(await startServer({ port: 0 }));
  const originA = `http://127.0.0.1:${servers[0].address().port}`;
  assert(![5173, 5189].includes(servers[0].address().port), 'Reserved owner origin');
  evidence.origins.push(originA);
  const health = await checkLocalServer(servers[0].address().port);
  assert(health.status === 'PASS', 'Owned server/source health');
  pass('OWNED_LOOPBACK_SERVER_HEALTH');
  edge = spawn(edgePath, [ '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-extensions', '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1365,900', 'about:blank',
    ...(process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() === 0 ? ['--no-sandbox'] : []) ],
    { stdio: 'ignore', windowsHide: true });
  const activePort = join(profile, 'DevToolsActivePort');
  const portText = await eventually(async () => existsSync(activePort) ? (await readFile(activePort,'utf8')).trim() : null, 'Edge CDP ready');
  const port = Number(portText.split(/\r?\n/)[0]);
  debugPort = port;
  assert(Number.isInteger(port) && port>0 && port<=65535,'Bad Edge CDP port');
  const list = await eventually(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    const pages = await response.json();
    return pages.find(p=>p.type==='page' && p.webSocketDebuggerUrl);
  }, 'Edge browser tab');
  const wsUrl = new URL(list.webSocketDebuggerUrl);
  assert(wsUrl.protocol==='ws:' && ['127.0.0.1','localhost'].includes(wsUrl.hostname), 'Unexpected CDP websocket host');
  ws = new WebSocket(wsUrl.href);
  await new Promise((resolve,reject)=>{
    const timer = setTimeout(()=>reject(new Error('Edge websocket connection timed out')),10000);
    ws.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
    ws.addEventListener('error',()=>{clearTimeout(timer);reject(new Error('Edge websocket unavailable'));},{once:true});
  });
  ws.addEventListener('message',({data})=>{
    const m=JSON.parse(data);
    if(m.id && pending.has(m.id)){
      const p=pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer);
      if(m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result||{});
    } else if(m.method === 'Runtime.exceptionThrown') browserErrors.push({type:'exception', detail:m.params?.exceptionDetails});
    else if(m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') browserErrors.push({type:'console', detail:m.params.args});
    else if(m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error') browserErrors.push({type:'log', detail:m.params.entry});
    else if(['WebAudio.contextCreated','WebAudio.contextChanged'].includes(m.method)) {
      const context = m.params.context;
      audioContexts.set(context.contextId, context);
    } else if(m.method === 'WebAudio.audioNodeCreated') audioNodes.push(m.params.node);
  });
  await cd('Page.enable');
  await cd('Runtime.enable');
  await cd('DOM.enable');
  await cd('Log.enable');
  if (audioFile) await cd('WebAudio.enable');
  try { await cd('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads,eventsEnabled:true}); }
  catch { await cd('Page.setDownloadBehavior',{behavior:'allow',downloadPath:downloads}); }
  await ready(originA);
  assert((await state())?.commitCount===1,'Initial editor repository unavailable');
  evidence.page = await evalPage("({url:location.href,title:document.title,trackRows:document.querySelectorAll('.track-row').length})");
  assert(evidence.page.url.startsWith(originA) && evidence.page.title.includes('VC Music'), 'Unexpected application page');
  pass('ISOLATED_EDGE_EDITOR_BOOT');

  const initialRepository = await repository();
  if (audioFile) {
    await setInputFiles('#audio-file-input', [audioFile]);
    const imported = await eventually(async () => {
      const value = await state();
      return value?.clipCount === 1 && value.assetCount === 1 ? value : null;
    }, 'normal single-audio UI import', 60000);
    assert(imported.trackCount === initialRepository.working.tracks.length && imported.allAligned, 'Normal import changed starter tracks or clip start');
    assert(imported.assetHashes[0] === stems[0].sha256, 'Imported asset identity differs');
    evidence.importedAudio = await verifyStoredSources();
    pass('ACTUAL_SINGLE_AUDIO_UI_IMPORT');
    pass('IMPORTED_BLOB_SHA256_AND_NATIVE_PCM_FORMAT');
  } else {
    // Use only the named, bounded first-party or owner-selected stem folder.
    const inputFiles = async () => {
      const { root: documentNode } = await cd('DOM.getDocument', { depth: 1 });
      const { nodeId } = await cd('DOM.querySelector', { nodeId: documentNode.nodeId, selector: '#stem-file-input' });
      assert(nodeId > 0, 'Missing aligned-stem input');
      await cd('DOM.setFileInputFiles', { nodeId, files: stems.map((x) => x.path) });
    };
    await inputFiles();
    await eventually(async () => await evalPage("Boolean(document.querySelector('#stem-import-dialog')?.open)"), 'import choice');
    assert(await evalPage("Boolean(document.querySelector('#stem-import-replace') && document.querySelector('#stem-import-append') && document.querySelector('#stem-import-cancel'))"), 'Missing three safe import choices');
    await evalPage("document.querySelector('#stem-import-cancel').click();true");
    await eventually(async () => await evalPage("!document.querySelector('#stem-import-dialog')"), 'cancelled import');
    assert((await state()).clipCount===0, 'Cancel changed project');
    pass('IMPORT_CANCEL_NO_MUTATION');
    await inputFiles();
    await eventually(async () => await evalPage("Boolean(document.querySelector('#stem-import-dialog')?.open)"), 'replacement choice');
    await evalPage("document.querySelector('#stem-import-replace').click();true");
    const imported = await eventually(async()=>{const v=await state();return v?.clipCount===stems.length?v:null;},'UI aligned stem import',60000);
    assert(imported.assetCount===new Set(stems.map(x=>x.sha256)).size && imported.trackCount===stems.length && imported.allAligned,'Aligned replacement count or assets incorrect');
    assert(stems.every(x=>imported.assetHashes.includes(x.sha256)), 'Input and imported source hashes differ');
    pass('REAL_WAV_STEM_UI_IMPORT_AND_HASHES');
  }
  const startTime = await evalPage("document.querySelector('#transport-time')?.textContent || ''");
  await evalPage("document.querySelector('#play-button').click();true");
  await eventually(async () => await evalPage(`document.querySelector('#transport-time')?.textContent !== ${JSON.stringify(startTime)}`), 'headless transport progression', 12000);
  if (audioFile) {
    const running = await eventually(async () => {
      const context = [...audioContexts.values()].find(c => c.contextType === 'realtime' && c.contextState === 'running');
      return context && await evalPage("document.querySelector('#play-button')?.getAttribute('aria-pressed') === 'true'") ? context : null;
    }, 'running Web Audio context and active play button');
    const before = (await cd('WebAudio.getRealtimeData', { contextId: running.contextId })).realtimeData;
    const after = await eventually(async () => {
      const data = (await cd('WebAudio.getRealtimeData', { contextId: running.contextId })).realtimeData;
      return data.currentTime > before.currentTime ? data : null;
    }, 'Web Audio clock progression');
    assert(audioNodes.some(n => n.contextId === running.contextId && n.nodeType === 'AudioBufferSource'), 'No actual Web Audio buffer source');
    evidence.playback = { context: running, clockBefore: before, clockAfter: after,
      sourceNodes: audioNodes.filter(n => n.contextId === running.contextId && n.nodeType === 'AudioBufferSource'),
      transportBefore: startTime, transportPlaying: await evalPage("document.querySelector('#transport-time').textContent"),
      playButtonPressed: true, humanAudible: 'NOT_RUN' };
  }
  await evalPage("document.querySelector('#stop-button').click();true");
  if (audioFile) {
    assert(await evalPage("document.querySelector('#play-button')?.getAttribute('aria-pressed') === 'false'"), 'Stop did not clear playing state');
    evidence.playback.transportStopped = await evalPage("document.querySelector('#transport-time').textContent");
    evidence.playback.stopButtonResult = 'PASS';
    pass('ACTUAL_WEB_AUDIO_PLAYBACK_AND_TRANSPORT');
  }
  pass('HEADLESS_TRANSPORT_ADVANCED_NOT_HUMAN_LISTENING');

  await evalPage(`(() => {document.querySelector('#open-commit').click();document.querySelector('#commit-message').value=${JSON.stringify(audioFile ? 'Accepted single source audio' : 'Accepted synthetic stems')};document.querySelector('#commit-submit').click();return true})()`);
  await eventually(async()=>(await state())?.commitCount===2,'saved version');
  const firstSaved = await repository();
  evidence.savedCommitId = firstSaved.branches[firstSaved.head];
  assert(evidence.savedCommitId && !initialRepository.commits[evidence.savedCommitId], 'Save did not create a new immutable version');
  for (const [id, commit] of Object.entries(initialRepository.commits)) {
    assert(sameValue(firstSaved.commits[id], commit), 'Save changed pre-existing immutable history');
  }
  assert(sameValue(firstSaved.commits[evidence.savedCommitId].snapshot, firstSaved.working), 'Saved version differs from imported working state');
  pass('IMMUTABLE_SAVED_VERSION');
  if (!audioFile) {
    await evalPage(`(() => {document.querySelector('#new-branch').click();document.querySelector('#name-dialog-input').value='livbitch-smoke';document.querySelector('#name-dialog button[value="default"]').click();return true})()`);
    await eventually(async()=>(await state())?.head==='livbitch-smoke','variation creation');

    // New musician-use gate: a mixer edit must be easy to read before committing,
    // preserve keyboard focus after persistence, support undo/redo, and show in
    // the saved-version diff. Only the existing first-party stems are used.
    const preMixer = await state();
    const gainPreview = await evalPage(`(() => {
      const slider = document.querySelector('[data-track-gain]');
      if (!slider) return null;
      slider.focus();
      slider.value = '0.70';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        text: slider.closest('[data-track-row]')?.querySelector('[data-track-gain-readout]')?.textContent,
        focused: document.activeElement === slider
      };
    })()`);
    assert(gainPreview?.text === '0.70' && gainPreview.focused, 'Live gain preview/focus missing');
    const afterGainInput = await state();
    assert(afterGainInput.revision === preMixer.revision && afterGainInput.commitCount === preMixer.commitCount,
      'Preview input wrote a repository revision');
    pass('UI_MIXER_GAIN_PREVIEW_WITHOUT_DURABLE_WRITE');
    await evalPage("document.querySelector('[data-track-gain]').dispatchEvent(new Event('change', { bubbles: true })); true");
    await eventually(async () => await evalPage(`(async () => {
      const m = await import('/src/storage/indexedDb.js');
      const r = await m.loadRepository();
      return r.working.tracks[0].gain === 0.7
        && document.activeElement?.matches('[data-track-gain]')
        && document.querySelector('[data-track-gain-readout]')?.textContent === '0.70';
    })()`), 'durable gain edit retains keyboard focus');

    const panPreview = await evalPage(`(() => {
      const slider = document.querySelector('[data-track-pan]');
      if (!slider) return null;
      slider.focus();
      slider.value = '-0.20';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        text: slider.closest('[data-track-row]')?.querySelector('[data-track-pan-readout]')?.textContent,
        focused: document.activeElement === slider
      };
    })()`);
    assert(panPreview?.text === '-0.20' && panPreview.focused, 'Live pan preview/focus missing');
    await evalPage("document.querySelector('[data-track-pan]').dispatchEvent(new Event('change', { bubbles: true })); true");
    await eventually(async () => await evalPage(`(async () => {
      const r = await (await import('/src/storage/indexedDb.js')).loadRepository();
      return r.working.tracks[0].pan === -0.2
        && document.activeElement?.matches('[data-track-pan]')
        && document.querySelector('[data-track-pan-readout]')?.textContent === '-0.20';
    })()`), 'durable pan edit retains keyboard focus');
    await evalPage("document.querySelector('#undo-edit').click(); true");
    await eventually(async () => await evalPage(`(async () => {
      const r = await (await import('/src/storage/indexedDb.js')).loadRepository();
      return r.working.tracks[0].pan === 0 && r.working.tracks[0].gain === 0.7;
    })()`), 'mixer undo');
    await evalPage("document.querySelector('#redo-edit').click(); true");
    await eventually(async () => await evalPage(`(async () => {
      const r = await (await import('/src/storage/indexedDb.js')).loadRepository();
      return r.working.tracks[0].pan === -0.2 && r.working.tracks[0].gain === 0.7;
    })()`), 'mixer redo');
    const afterMixer = await state();
    assert(afterMixer.assetHashes.join(',') === preMixer.assetHashes.join(',')
      && afterMixer.clipCount === preMixer.clipCount
      && afterMixer.commitCount === preMixer.commitCount,
      'Mixer edit mutated imported source identity or immutable history');
    pass('UI_MIXER_GAIN_PAN_KEYBOARD_FOCUS_UNDO_REDO');
    await evalPage(`(() => {const i=document.querySelector('#bpm-input');i.value='126';i.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    await eventually(async()=>(await state())?.bpm===126,'working BPM edit');
    await evalPage(`(() => {document.querySelector('#open-commit').click();document.querySelector('#commit-message').value='Alter tempo on variation';document.querySelector('#commit-submit').click();return true})()`);
    await eventually(async()=>(await state())?.commitCount===3,'variation version');
    await evalPage(`document.querySelector('#open-version-lab').click();true`);
    await eventually(async()=>await evalPage("Boolean(document.querySelector('#version-lab-dialog')?.open && document.querySelector('#vl-compare'))"),'Version Lab');
    const changeCount=await evalPage(`(() => {document.querySelector('#vl-compare').click();return document.querySelectorAll('#vl-compare-results .change-row').length})()`);
    assert(changeCount>0,'Version Lab comparison did not show changed fields');
    const mixerDiff = await evalPage("document.querySelector('#vl-compare-results')?.textContent || ''");
    assert(mixerDiff.includes('gain:') && mixerDiff.includes('pan:') && mixerDiff.includes('Tempo:'),
      'Saved-version compare did not show the real mixer and tempo changes');
    pass('UI_VERSION_VARIATION_COMPARE');

    await evalPage(`(() => {document.querySelector('#version-lab-dialog').close();document.querySelector('#export-wav').click();return true})()`);
    await eventually(async()=>await evalPage("Boolean(document.querySelector('#version-lab-export-dialog')?.open && document.querySelector('#vl-render-wav'))"),'WAV dialog');
    await evalPage(`(() => {document.querySelector('#vl-sample-rate').value='48000';document.querySelector('#vl-bit-depth').value='24';document.querySelector('#vl-render-wav').click();return true})()`);
    const wave=await downloadFile('.wav');
    await verifyWav(wave.bytes);
    const exportUi=await evalPage("document.querySelector('#vl-export-result')?.textContent||''");
    assert(exportUi.includes('Rendered'),'WAV UI did not confirm rendering');
    pass('UI_EXPORT_WAV_AND_INDEPENDENT_PCM_HEADER');
  }
  const savedRepository = await repository();
  const expectedCommitCount = audioFile ? 2 : 3;
  evidence.savedCommitId = savedRepository.branches[savedRepository.head];
  evidence.repositoryId = savedRepository.id;
  evidence.historyIds = Object.keys(savedRepository.commits);
  if (audioFile) {
    const screenshot = await cd('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(output, 'saved-version.png'), Buffer.from(screenshot.data, 'base64'));
  }

  await evalPage(`(() => {document.querySelector('#version-lab-export-dialog')?.close();document.querySelector('#export-project').click();return true})()`);
  const portable=await downloadFile('.vcmusic.json');
  const payload=JSON.parse(portable.bytes.toString('utf8'));
  assert(payload.format==='app-vc-music/portable-repository' && payload.formatVersion===2,'Portable envelope');
  assert(Array.isArray(payload.missingAssets)&&payload.missingAssets.length===0,'Portable missing assets');
  const hashes=Object.keys(payload.assetData||{});
  assert(hashes.length===new Set(stems.map(x=>x.sha256)).size && Object.keys(payload.repository.commits).length===expectedCommitCount,'Portable history/assets');
  for(const hash of hashes){
    const base64=payload.assetData[hash].split(',')[1];
    assert(createHash('sha256').update(Buffer.from(base64,'base64')).digest('hex')===hash,'Portable asset SHA-256');
  }
  assert(stems.every(source => hashes.includes(source.sha256)), 'Backup lost an expected source');
  assert(sameValue(payload.repository, savedRepository), 'Backup changed repository, saved version or history');
  evidence.backup = { filename: portable.name, bytes: portable.bytes.length,
    sha256: createHash('sha256').update(portable.bytes).digest('hex'),
    sourceHashes: hashes, savedCommitId: evidence.savedCommitId,
    historyIds: Object.keys(payload.repository.commits), repositoryId: payload.repository.id };
  pass('UI_PORTABLE_BACKUP_AND_INDEPENDENT_SHA256');
  pass('BACKUP_SAVED_VERSION_AND_HISTORY_PRESERVED');

  servers.push(await startServer({ port: 0 }));
  const originB=`http://127.0.0.1:${servers[1].address().port}`;
  assert(originA!==originB,'Restore requires an independent origin');
  assert(![5173, 5189].includes(servers[1].address().port), 'Reserved owner origin');
  evidence.origins.push(originB);
  assert((await checkLocalServer(servers[1].address().port)).status === 'PASS', 'Restore server/source health');
  await ready(originB);
  const beforeRestore = await eventually(async () => {
    const value = await repository();
    return value && value.id !== savedRepository.id ? value : null;
  }, 'independent empty repository');
  assert(Object.keys(beforeRestore.working.assets).length === 0, 'Restore origin is not empty');
  const { root: restoreDoc } = await cd('DOM.getDocument', { depth: 1 });
  const { nodeId: restoreInput } = await cd('DOM.querySelector', { nodeId: restoreDoc.nodeId, selector: '#project-file-input' });
  assert(restoreInput > 0, 'Missing portable project input');
  await cd('DOM.setFileInputFiles', { nodeId: restoreInput, files: [join(downloads, portable.name)] });
  await eventually(async()=>{const s=await state();return s?.id===payload.repository.id && s.commitCount===expectedCommitCount && s.clipCount===stems.length?s:null;},'cross-origin UI portable restore');
  const restored=await evalPage(`(async()=>{
    const m=await import('/src/storage/indexedDb.js');
    for(const h of ${JSON.stringify(hashes)}) { const blob=await m.getAssetBlob(h);if(!blob || await m.sha256Blob(blob)!==h) return false; }
    return true;
  })()`);
  assert(restored,'Restored browser assets lack exact SHA-256');
  await cd('Page.reload', {ignoreCache:true});
  await eventually(async()=>{const s=await state();return s?.id===payload.repository.id&&s.commitCount===expectedCommitCount&&s.clipCount===stems.length;},'restored state after reload');
  const afterReload = await repository();
  // Restore assigns a new origin-local CAS revision; all other durable data must survive.
  const withoutRevision = ({ revision, ...value }) => value;
  assert(sameValue(withoutRevision(afterReload), withoutRevision(payload.repository)), 'Restore/reload changed source metadata, immutable history or repository identity');
  const restoredSources = await verifyStoredSources();
  evidence.restore = { status: 'PASS', initialRepositoryId: beforeRestore.id, repositoryId: afterReload.id,
    savedCommitId: afterReload.branches[afterReload.head], historyIds: Object.keys(afterReload.commits),
    revision: afterReload.revision, sourceAudio: restoredSources, reloadVerified: true };
  if (audioFile) {
    const screenshot = await cd('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(output, 'restored-reload.png'), Buffer.from(screenshot.data, 'base64'));
  }
  pass('INDEPENDENT_ORIGIN_RESTORE_RELOAD_ASSET_HASH');
  pass('RELOADED_SOURCE_BYTES_AND_COMPLETE_HISTORY_PRESERVED');

  assert(browserErrors.length===0,'Uncaught browser exception occurred');
  pass('BROWSER_UNCAUGHT_EXCEPTION_ZERO');
  summary={schema:'app-vc-music/browser-acceptance.v1',status:'PASS',sourceHead:expectedHead,sourceBranch:branch,gates,
    [audioFile ? 'audioFiles' : 'stemFiles']:stems.map(({name,bytes,sha256,sampleRate,frames,channels,bitDepth})=>({name,bytes,sha256,sampleRate,frames,channels,bitDepth})),
    restoredCommits:expectedCommitCount,...(!audioFile ? {wavSampleRate:48000,wavBitDepth:24} : {}),
    evidence,browserErrors,
    reportUtc:new Date().toISOString(),privateMediaMoved:false,manualAudibleAcceptance:'NOT_RUN',nativePicker:'NOT_RUN',originalAudacitySong:'NOT_RUN'};
  // Final success is reported only after owned cleanup and source postconditions.
}catch(error){
  summary={schema:'app-vc-music/browser-acceptance.v1',status:'FAIL',evidence,browserErrors,sourceHead:expectedHead,sourceBranch:branch,gates,reason:String(error.message).slice(0,450),reportUtc:new Date().toISOString(),privateMediaMoved:false,manualAudibleAcceptance:'NOT_RUN'};
  await writeFile(reportPath,JSON.stringify(summary,null,2),'utf8').catch(()=>{});
  console.error('FAIL: REPEATABLE_FIRST_PARTY_BROWSER_ACCEPTANCE ' + summary.reason);
  process.exitCode=1;
}finally{
  const cleanupErrors = [];
  const cleanupCheck = async (name, action) => {
    try { await action(); evidence.cleanup[name] = 'PASS'; pass(name); }
    catch (error) { evidence.cleanup[name] = 'FAIL'; cleanupErrors.push(name + ': ' + error.message); process.exitCode = 1; }
  };
  await cleanupCheck('OWNED_BROWSER_CDP_SHUTDOWN', async () => {
    assert(debugPort && ws?.readyState === WebSocket.OPEN, 'Owned browser control unavailable; preserve profile');
    evidence.cleanup.browserShutdown = await shutdownAcceptanceBrowser({
      requestClose: () => cd('Browser.close', {}, 5000),
      waitForEndpointClosed: () => eventually(async () => {
        try { await fetch(`http://127.0.0.1:${debugPort}/json/version`, {signal:AbortSignal.timeout(800)}); return false; }
        catch (error) { return error.cause?.code === 'ECONNREFUSED'; }
      }, 'owned debug endpoint closed', 10000),
    });
    if (edge?.pid) await eventually(() => edge.exitCode !== null || edge.signalCode !== null, 'owned launcher exit', 10000);
  });
  try{ws?.close();}catch{}
  for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error('CDP closing'));}
  pending.clear();
  await cleanupCheck('OWNED_LOOPBACK_SERVERS_CLOSED', async () => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      assert(!server.listening, 'Owned server still listening');
    }
  });
  await cleanupCheck('OWNED_BROWSER_PROFILE_CLEANUP', async () => {
    assert(evidence.cleanup.OWNED_BROWSER_CDP_SHUTDOWN === 'PASS', 'Browser shutdown unverified; profile retained');
    const profilePart = relative(tmpdir(), profile);
    assert(profilePart && !isAbsolute(profilePart) && !profilePart.startsWith('..') && basename(profile).startsWith('vcmusic-owned-edge-'), 'Profile escaped owned temporary root');
    await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});
    assert(!existsSync(profile), 'Owned profile remains');
  });
  await cleanupCheck('SOURCE_POSTCONDITION', async () => {
    assert(readGit('rev-parse','HEAD') === expectedHead && readGit('branch','--show-current') === branch
      && !readGit('status','--porcelain=v1','--untracked-files=all'), 'Source changed during acceptance');
    for (const source of stems) assert(createHash('sha256').update(await readFile(source.path)).digest('hex') === source.sha256, 'Original source bytes changed');
  });
  summary ||= { schema:'app-vc-music/browser-acceptance.v1', status:'FAIL', sourceHead:expectedHead, sourceBranch:branch };
  Object.assign(summary, { evidence, browserErrors, gates, cleanupErrors });
  if (cleanupErrors.length || browserErrors.length) summary.status = 'FAIL';
  await writeFile(reportPath, JSON.stringify(summary,null,2), 'utf8');
  console.log(summary.status + ': REPEATABLE_FIRST_PARTY_BROWSER_ACCEPTANCE');
  console.log('REPORT=' + reportPath);
}
