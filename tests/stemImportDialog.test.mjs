import test from 'node:test';
import assert from 'node:assert/strict';
import { createRepository } from '../src/domain/model.js';
import { createCommit, stableStringify } from '../src/domain/versionControl.js';
import { applyStemImport, planStemImport } from '../src/domain/stemImport.js';
import { requestStemImportChoice, runStemImport } from '../src/ui/stemImportDialog.js';
import { shouldHandleUnmodifiedEditorShortcut } from '../src/ui/iconControls.js';

function freshRepository() {
  const repository = createRepository();
  createCommit(repository, 'Initial project');
  repository.revision = 1;
  return repository;
}

function dialogHarness() {
  const listeners = new Map();
  const buttons = new Map();
  const attrs = new Map();
  let focused;
  let triggerFocusCount = 0;
  const dialog = {
    open: false, removed: false, innerHTML: '',
    setAttribute(name, value) { attrs.set(name, value); },
    addEventListener(name, fn) { listeners.set(name, fn); },
    showModal() { this.open = true; },
    close() { this.open = false; listeners.get('close')?.(); },
    remove() { this.removed = true; },
    querySelector(selector) {
      if (!this.innerHTML.includes(`id="${selector.slice(1)}"`)) return null;
      if (!buttons.has(selector)) {
        const events = new Map();
        buttons.set(selector, { addEventListener: (name, fn) => events.set(name, fn),
          focus: () => { focused = selector; }, click: () => events.get('click')?.() });
      }
      return buttons.get(selector);
    },
  };
  const documentRef = {
    createElement(tag) { assert.equal(tag, 'dialog'); return dialog; },
    body: { append(element) { assert.equal(element, dialog); } },
    querySelector(selector) {
      if (selector === '#import-stems') return { focus: () => { triggerFocusCount += 1; } };
      if (selector === 'dialog[open]') return dialog.open ? dialog : null;
      return null;
    },
  };
  return { documentRef, dialog, attrs, listeners, focused: () => focused, triggerFocusCount: () => triggerFocusCount };
}

for (const choice of ['replace', 'append', 'cancel']) {
  test(`fresh-project dialog exposes readable choices and resolves the ${choice} click exactly once`, async () => {
    const h = dialogHarness();
    const pending = requestStemImportChoice(planStemImport(freshRepository()), 5, h.documentRef);
    assert.equal(h.dialog.open, true);
    assert.equal(h.attrs.get('aria-labelledby'), 'stem-import-title');
    assert.equal(h.attrs.get('aria-describedby'), 'stem-import-description');
    assert.match(h.dialog.innerHTML, /Use imported stems as the project&#39;s tracks/);
    assert.match(h.dialog.innerHTML, /Keep existing tracks and append stems/);
    assert.match(h.dialog.innerHTML, /original saved version will remain in history/);
    assert.equal(h.focused(), '#stem-import-cancel');
    const button = h.dialog.querySelector(`#stem-import-${choice}`);
    button.click();
    button.click();
    assert.equal(await pending, choice);
    assert.equal(h.dialog.open, false);
    assert.equal(h.dialog.removed, true);
    assert.equal(h.triggerFocusCount(), 1);
  });
}

test('protected-project dialog offers append and cancel but no replacement control', async () => {
  const repository = freshRepository();
  repository.working.tracks[0].name = 'My track';
  const h = dialogHarness();
  const pending = requestStemImportChoice(planStemImport(repository), 5, h.documentRef);
  assert.equal(h.dialog.querySelector('#stem-import-replace'), null);
  assert.match(h.dialog.innerHTML, /Existing tracks are protected/);
  h.dialog.querySelector('#stem-import-cancel').click();
  assert.equal(await pending, 'cancel');
});

for (const eventName of ['cancel', 'close']) {
  test(`native ${eventName} dismisses without choosing an import and returns focus`, async () => {
    const h = dialogHarness();
    const pending = requestStemImportChoice(planStemImport(freshRepository()), 1, h.documentRef);
    let prevented = false;
    h.listeners.get(eventName)({ preventDefault: () => { prevented = true; } });
    assert.equal(await pending, 'cancel');
    if (eventName === 'cancel') assert.equal(prevented, true);
    assert.equal(h.triggerFocusCount(), 1);
  });
}

test('modal choice suppresses global transport shortcuts', async () => {
  const h = dialogHarness();
  const pending = requestStemImportChoice(planStemImport(freshRepository()), 1, h.documentRef);
  const target = { ownerDocument: h.documentRef, closest: () => null };
  assert.equal(shouldHandleUnmodifiedEditorShortcut({ target, code: 'Space', key: ' ' }, h.documentRef), false);
  h.dialog.querySelector('#stem-import-cancel').click();
  await pending;
});

test('cancel runs no audio preparation, storage or apply work and leaves the complete project unchanged', async () => {
  const repository = freshRepository();
  const before = stableStringify(repository);
  const h = dialogHarness();
  const pending = runStemImport({ files: [{ name: 'Drums.wav' }], getRepository: () => repository,
    choose: (plan, count) => requestStemImportChoice(plan, count, h.documentRef),
    prepare: () => assert.fail('cancel must not hash, decode or store audio'),
    apply: () => assert.fail('cancel must not mutate or save the project') });
  h.dialog.querySelector('#stem-import-cancel').click();
  assert.equal(await pending, false);
  assert.equal(stableStringify(repository), before);
});

for (const choice of ['replace', 'append']) {
  test(`the ${choice} click imports the batch once through the guarded domain operation`, async () => {
    const repository = freshRepository();
    const initialHistory = stableStringify(repository.commits);
    const h = dialogHarness();
    const files = [{ name: '10_Bass.wav', size: 4 }, { name: '2_Drums.wav', size: 4 }];
    let prepareCalls = 0;
    let applyCalls = 0;
    const pending = runStemImport({ files, getRepository: () => repository,
      choose: (plan, count) => requestStemImportChoice(plan, count, h.documentRef),
      prepare: async (sorted) => {
        prepareCalls += 1;
        assert.deepEqual(sorted.map((f) => f.name), ['2_Drums.wav', '10_Bass.wav']);
        return sorted.map((file, i) => ({ file, hash: String(i + 1).repeat(64), analysis: { duration: 1, peaks: [] } }));
      },
      apply: (batch, plan, selectedChoice) => {
        applyCalls += 1;
        applyStemImport(repository, batch, plan, selectedChoice);
        return true;
      } });
    h.dialog.querySelector(`#stem-import-${choice}`).click();
    assert.equal(await pending, true);
    assert.equal(prepareCalls, 1);
    assert.equal(applyCalls, 1);
    assert.equal(repository.working.tracks.length, choice === 'replace' ? 2 : 5);
    assert.equal(stableStringify(repository.commits), initialHistory);
  });
}

test('state changes during the dialog reject import before audio preparation', async () => {
  const repository = freshRepository();
  const h = dialogHarness();
  const pending = runStemImport({ files: [{ name: 'Drums.wav' }], getRepository: () => repository,
    choose: (plan, count) => requestStemImportChoice(plan, count, h.documentRef),
    prepare: () => assert.fail('stale choice must not prepare sources'), apply: () => assert.fail('stale choice must not apply') });
  repository.working.tracks[0].name = 'Changed while choosing';
  const afterEdit = stableStringify(repository);
  h.dialog.querySelector('#stem-import-replace').click();
  await assert.rejects(pending, /project changed/);
  assert.equal(stableStringify(repository), afterEdit);
});

test('state changes while audio is prepared cannot remove or append tracks', async () => {
  const repository = freshRepository();
  let afterEdit;
  await assert.rejects(runStemImport({ files: [{ name: 'Drums.wav', size: 4 }], getRepository: () => repository,
    choose: async () => 'replace',
    prepare: async (files) => {
      repository.working.tracks[0].gain = 0.2;
      afterEdit = stableStringify(repository);
      return [{ file: files[0], hash: 'a'.repeat(64), analysis: { duration: 1, peaks: [] } }];
    }, apply: (batch, plan, choice) => applyStemImport(repository, batch, plan, choice) }), /project changed/);
  assert.equal(stableStringify(repository), afterEdit);
});

test('an empty file selection opens no dialog and performs no work', async () => {
  assert.equal(await runStemImport({ files: [], getRepository: () => assert.fail(),
    choose: () => assert.fail(), prepare: () => assert.fail(), apply: () => assert.fail() }), false);
});
