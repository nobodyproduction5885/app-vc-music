import { migrateRepository, referencedAssetHashes, validateRepository } from '../domain/repositoryIntegrity.js';

const DB_NAME = 'app-vc-music';
const DB_VERSION = 2;
const REPOSITORY_KEY = 'repository';
const PORTABLE_FORMAT = 'app-vc-music/portable-repository';
const PORTABLE_VERSION = 2;

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx) {
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction was aborted.'));
  });
  // A request failure can reject the transaction before the surrounding async
  // function reaches its catch block. Mark that rejection handled here while
  // preserving the original rejected promise for callers that await it.
  void done.catch(() => {});
  return done;
}

async function abortAndDrain(tx, done) {
  try {
    tx.abort();
  } catch {}
  try {
    await done;
  } catch {}
}

function nextRevision(currentRevision) {
  const next = Number(currentRevision) + 1;
  if (!Number.isSafeInteger(next) || next < 1) throw new Error('Repository revision limit was exceeded.');
  return next;
}

export async function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      if (!db.objectStoreNames.contains('state')) db.createObjectStore('state');
      if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets');
      if (!db.objectStoreNames.contains('metadata')) db.createObjectStore('metadata');
      request.transaction.objectStore('metadata').put(
        { databaseVersion: DB_VERSION, upgradedFrom: event.oldVersion, upgradedAt: new Date().toISOString() },
        'schema',
      );
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Database upgrade is blocked by another open VC Music tab.'));
  });
}

export async function loadRepository() {
  const db = await openDatabase();
  try {
    const tx = db.transaction('state', 'readonly');
    const stored = await requestToPromise(tx.objectStore('state').get(REPOSITORY_KEY));
    if (!stored) return null;
    const migrated = migrateRepository(stored);
    validateRepository(migrated);
    const needsMigrationWrite = stored.schemaVersion !== migrated.schemaVersion
      || stored.revision !== migrated.revision
      || !stored.releases;
    if (needsMigrationWrite) {
      db.close();
      await saveRepository(migrated);
    }
    return migrated;
  } finally {
    try {
      db.close();
    } catch {}
  }
}

export async function saveRepository(repository) {
  const migrated = migrateRepository(repository);
  validateRepository(migrated);
  const expectedRevision = migrated.revision;
  const db = await openDatabase();
  const tx = db.transaction('state', 'readwrite');
  const done = transactionDone(tx);
  try {
    const store = tx.objectStore('state');
    const stored = await requestToPromise(store.get(REPOSITORY_KEY));
    let revision = 1;
    if (stored) {
      const current = migrateRepository(stored);
      validateRepository(current);
      if (current.id !== migrated.id) {
        throw new Error('A different repository replaced the open project. Reload before saving.');
      }
      if (current.revision !== expectedRevision) {
        throw new Error('The repository changed in another tab. Reload before saving to avoid data loss.');
      }
      revision = nextRevision(current.revision);
    }
    migrated.revision = revision;
    store.put(migrated, REPOSITORY_KEY);
    await done;
    repository.revision = revision;
    return migrated;
  } catch (error) {
    await abortAndDrain(tx, done);
    throw error;
  } finally {
    db.close();
  }
}

export async function putAssetBlob(hash, blob) {
  if (!/^[a-f0-9]{64}$/i.test(hash)) throw new Error('Asset key must be a SHA-256 hash.');
  const db = await openDatabase();
  try {
    const tx = db.transaction('assets', 'readwrite');
    tx.objectStore('assets').put(blob, hash);
    await transactionDone(tx);
  } finally {
    db.close();
  }
}

export async function getAssetBlob(hash) {
  const db = await openDatabase();
  try {
    const tx = db.transaction('assets', 'readonly');
    return (await requestToPromise(tx.objectStore('assets').get(hash))) ?? null;
  } finally {
    db.close();
  }
}

export async function sha256Blob(blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function blobToDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return `data:${blob.type || 'application/octet-stream'};base64,${btoa(binary)}`;
}

export function dataUrlToBlob(dataUrl) {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(String(dataUrl));
  if (!match) throw new Error('Invalid embedded asset data.');
  const mime = match[1] || 'application/octet-stream';
  const isBase64 = Boolean(match[2]);
  let raw;
  try {
    raw = isBase64 ? atob(match[3]) : decodeURIComponent(match[3]);
  } catch {
    throw new Error('Invalid embedded asset encoding.');
  }
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

export async function exportPortableRepository(repository, options = {}) {
  const safeRepository = migrateRepository(repository);
  validateRepository(safeRepository);
  const readAsset = options.getAssetBlob || getAssetBlob;
  const assetData = {};
  const missingAssets = [];
  for (const hash of [...referencedAssetHashes(safeRepository)].sort()) {
    const blob = await readAsset(hash);
    if (!blob) {
      missingAssets.push(hash);
      continue;
    }
    const actualHash = await sha256Blob(blob);
    if (actualHash !== hash.toLowerCase()) {
      throw new Error(`Stored audio source ${hash.slice(0, 12)} failed SHA-256 validation.`);
    }
    assetData[hash] = await blobToDataUrl(blob);
  }

  return JSON.stringify(
    {
      format: PORTABLE_FORMAT,
      formatVersion: PORTABLE_VERSION,
      exportedAt: new Date().toISOString(),
      repository: safeRepository,
      assetData,
      missingAssets,
    },
    null,
    2,
  );
}

export async function preparePortableImport(text) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error('Project file is not valid JSON.');
  }
  if (payload?.format !== PORTABLE_FORMAT || ![1, PORTABLE_VERSION].includes(payload?.formatVersion)) {
    throw new Error('Unsupported VC Music project format.');
  }
  const repository = migrateRepository(payload.repository);
  validateRepository(repository);
  const assetBlobs = new Map();
  for (const [hash, dataUrl] of Object.entries(payload.assetData || {})) {
    if (!/^[a-f0-9]{64}$/i.test(hash)) throw new Error('Portable project contains an invalid asset key.');
    const blob = dataUrlToBlob(dataUrl);
    const actualHash = await sha256Blob(blob);
    if (actualHash !== hash.toLowerCase()) {
      throw new Error(`Embedded audio source ${hash.slice(0, 12)} failed SHA-256 validation.`);
    }
    assetBlobs.set(hash, blob);
  }
  const reachable = referencedAssetHashes(repository);
  const missingAssets = [...reachable].filter((hash) => !assetBlobs.has(hash)).sort();
  return { repository, assetBlobs, missingAssets };
}

async function replaceRepositoryAtomically(prepared) {
  const db = await openDatabase();
  const tx = db.transaction(['state', 'assets'], 'readwrite');
  const done = transactionDone(tx);
  try {
    const state = tx.objectStore('state');
    const stored = await requestToPromise(state.get(REPOSITORY_KEY));
    let revision = 1;
    if (stored) {
      const current = migrateRepository(stored);
      validateRepository(current);
      if (current.id === prepared.repository.id) revision = nextRevision(current.revision);
    }
    prepared.repository.revision = revision;
    validateRepository(prepared.repository);
    for (const [hash, blob] of prepared.assetBlobs) tx.objectStore('assets').put(blob, hash);
    state.put(prepared.repository, REPOSITORY_KEY);
    await done;
  } catch (error) {
    await abortAndDrain(tx, done);
    throw error;
  } finally {
    db.close();
  }
}

export async function importPortableRepository(text, options = {}) {
  const prepared = await preparePortableImport(text);
  const replace = options.replaceRepository || replaceRepositoryAtomically;
  await replace(prepared);
  return { repository: prepared.repository, missingAssets: prepared.missingAssets };
}
