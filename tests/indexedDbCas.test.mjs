import test from 'node:test';
import assert from 'node:assert/strict';

import { createRepository } from '../src/domain/model.js';
import { exportPortableRepository, importPortableRepository, loadRepository, saveRepository } from '../src/storage/indexedDb.js';

function clone(value) {
  return structuredClone(value);
}

class FakeStore {
  constructor(transaction, data) {
    this.transaction = transaction;
    this.data = data;
  }

  get(key) {
    return this.transaction.request(() => this.data.has(key) ? clone(this.data.get(key)) : undefined);
  }

  put(value, key) {
    return this.transaction.request(() => {
      if (this.transaction.database.failNextPut) {
        this.transaction.database.failNextPut = false;
        throw new Error('simulated write failure');
      }
      this.data.set(key, clone(value));
      return key;
    });
  }
}

class FakeTransaction {
  constructor(database, storeNames) {
    this.database = database;
    this.storeNames = Array.isArray(storeNames) ? storeNames : [storeNames];
    this.pending = 0;
    this.started = false;
    this.completed = false;
    this.aborted = false;
    this.completionQueued = false;
    this.error = null;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
  }

  objectStore(name) {
    if (!this.storeNames.includes(name) || !this.database.stores.has(name)) throw new Error(`Unknown fake store ${name}.`);
    return new FakeStore(this, this.database.stores.get(name));
  }

  request(action) {
    const request = { result: undefined, error: null, onsuccess: null, onerror: null };
    this.started = true;
    this.pending += 1;
    queueMicrotask(() => {
      if (this.aborted) return;
      try {
        request.result = action();
        request.onsuccess?.();
        this.pending -= 1;
        this.queueCompletion();
      } catch (error) {
        request.error = error;
        this.error = error;
        request.onerror?.();
        this.aborted = true;
        this.onerror?.();
        this.onabort?.();
      }
    });
    return request;
  }

  queueCompletion() {
    if (this.aborted || this.pending || this.completionQueued || this.completed) return;
    this.completionQueued = true;
    queueMicrotask(() => {
      this.completionQueued = false;
      if (!this.aborted && !this.pending && !this.completed) {
        this.completed = true;
        this.oncomplete?.();
      }
    });
  }

  abort() {
    if (this.aborted || this.completed) return;
    this.aborted = true;
    this.error ||= new Error('fake transaction aborted');
    queueMicrotask(() => this.onabort?.());
  }
}

class FakeDatabase {
  constructor() {
    this.stores = new Map();
    this.failNextPut = false;
    this.objectStoreNames = { contains: (name) => this.stores.has(name) };
    this.onversionchange = null;
  }

  createObjectStore(name) {
    this.stores.set(name, new Map());
  }

  transaction(storeNames) {
    return new FakeTransaction(this, storeNames);
  }

  close() {}
}

class FakeIndexedDb {
  constructor() {
    this.database = null;
  }

  open() {
    const request = { result: null, transaction: null, onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null };
    queueMicrotask(() => {
      const isUpgrade = !this.database;
      this.database ||= new FakeDatabase();
      request.result = this.database;
      if (isUpgrade) {
        request.transaction = {
          objectStore: (name) => new FakeStore({ database: this.database, request: (action) => {
            const result = action();
            return { result, onsuccess: null, onerror: null };
          } }, this.database.stores.get(name)),
        };
        request.onupgradeneeded?.({ oldVersion: 0 });
      }
      request.onsuccess?.();
    });
    return request;
  }
}

async function nextTurn() {
  await new Promise((resolve) => setImmediate(resolve));
}

test('IndexedDB saves compare repository identity and revision atomically without unhandled transaction failures', async () => {
  const originalIndexedDb = globalThis.indexedDB;
  const fakeIndexedDb = new FakeIndexedDb();
  globalThis.indexedDB = fakeIndexedDb;
  const unhandled = [];
  const captureUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', captureUnhandled);
  try {
    const repository = createRepository('CAS');
    const initial = await saveRepository(repository);
    assert.equal(initial.revision, 1);
    assert.equal(repository.revision, 1);

    const stale = structuredClone(repository);
    repository.working.name = 'Saved by A';
    const accepted = await saveRepository(repository);
    assert.equal(accepted.revision, 2);
    assert.equal(repository.revision, 2);

    stale.working.name = 'Stale B overwrite';
    await assert.rejects(() => saveRepository(stale), /changed in another tab/);
    assert.equal(stale.revision, 1);
    const durableAfterStale = await loadRepository();
    assert.equal(durableAfterStale.revision, 2);
    assert.equal(durableAfterStale.working.name, 'Saved by A');

    const otherRepository = createRepository('Other repository');
    await assert.rejects(() => saveRepository(otherRepository), /different repository replaced/);

    const backup = await exportPortableRepository(durableAfterStale, { getAssetBlob: async () => null });
    repository.working.name = 'Advance before restore';
    await saveRepository(repository);
    const restored = await importPortableRepository(backup);
    assert.equal(restored.repository.id, repository.id);
    assert.equal(restored.repository.revision, 4);
    assert.equal((await loadRepository()).revision, 4);

    const failed = structuredClone(restored.repository);
    failed.working.name = 'Must not become durable';
    fakeIndexedDb.database.failNextPut = true;
    await assert.rejects(() => saveRepository(failed), /simulated write failure/);
    assert.equal(failed.revision, 4);
    assert.equal((await loadRepository()).working.name, 'Saved by A');
    await nextTurn();
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', captureUnhandled);
    if (originalIndexedDb === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = originalIndexedDb;
  }
});
