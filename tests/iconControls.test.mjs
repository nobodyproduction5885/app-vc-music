import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildActionButtonModel,
  configureActionButton,
  isInteractiveElement,
  isModalOpen,
  isTextEditingTarget,
  renderActionButton,
  renderToolbarGroup,
  shouldHandleSaveShortcut,
  shouldHandleUndoShortcut,
  shouldHandleUnmodifiedEditorShortcut,
  shouldSuppressGlobalShortcut,
  updateActionButton,
} from '../src/ui/iconControls.js';

function fakeButton(initial = {}) {
  const attributes = new Map(Object.entries(initial.attributes || {}));
  return {
    tagName: 'BUTTON',
    className: initial.className || '',
    disabled: Boolean(initial.disabled),
    id: initial.id || '',
    innerHTML: initial.innerHTML || '',
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
  };
}

function fakeTarget({ tagName = 'DIV', role = null, type = null, contentEditable = false } = {}) {
  const target = {
    tagName,
    isContentEditable: contentEditable,
    getAttribute(name) {
      if (name === 'type') return type;
      if (name === 'role') return role;
      return null;
    },
    matches(selector) {
      return contentEditable && selector.includes('contenteditable');
    },
  };
  target.closest = (selector) => {
    const tag = tagName.toLowerCase();
    if (selector.includes(tag)) return target;
    if (role && selector.includes(`[role="${role}"]`)) return target;
    if (contentEditable && selector.includes('contenteditable')) return target;
    return null;
  };
  return target;
}

const background = fakeTarget();
const noModal = { querySelector: () => null };
const openModal = { querySelector: (selector) => (selector === 'dialog[open]' ? {} : null) };

test('icon-only buttons carry canonical accessible and tooltip metadata', () => {
  const html = renderActionButton('toggle-playback', {
    attributes: { 'data-playback-hook': 'primary' },
    className: 'transport-button',
    id: 'play-toggle',
    pressed: true,
    value: 'play',
  });
  assert.match(html, /id="play-toggle"/);
  assert.match(html, /class="[^"]*transport-button/);
  assert.match(html, /data-action-id="toggle-playback"/);
  assert.match(html, /data-playback-hook="primary"/);
  assert.match(html, /aria-label="Pause"/);
  assert.match(html, /data-tooltip="Pause"/);
  assert.match(html, /data-tooltip-shortcut="Space"/);
  assert.match(html, /aria-keyshortcuts="Space"/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /value="play"/);
  assert.match(html, /<svg[^>]+aria-hidden="true"/);
  assert.doesNotMatch(html, /command-label/);
});

test('labels and custom attributes are escaped while unsafe attributes fail closed', () => {
  const html = renderActionButton('delete-track', {
    attributes: { 'data-track-id': '\"><unsafe>' },
    context: { trackName: '<img src=x onerror=alert(1)>' },
  });
  assert.match(html, /aria-label="Delete &lt;img src=x onerror=alert\(1\)&gt;"/);
  assert.match(html, /data-track-id="&quot;&gt;&lt;unsafe&gt;"/);
  assert.doesNotMatch(html, /<img/);
  assert.throws(() => renderActionButton('stop-playback', { attributes: { onclick: 'bad()' } }), /Unsafe/);
  assert.throws(() => renderActionButton('stop-playback', { type: 'link' }), /Unsupported button type/);
});

test('icon-plus-text and documented text-only controls render visible labels', () => {
  const iconText = renderActionButton('save-version');
  assert.match(iconText, /<svg/);
  assert.match(iconText, /<span class="command-label">Save version<\/span>/);
  const exception = renderActionButton('cancel-dialog');
  assert.doesNotMatch(exception, /<svg/);
  assert.match(exception, />Cancel<\/span>/);
  assert.equal(buildActionButtonModel('toggle-snap', { pressed: false }).pressed, false);
});

test('configure and update preserve stable element hooks, type, and value', () => {
  const button = fakeButton({
    attributes: { type: 'submit', value: 'commit' },
    className: 'primary existing-hook',
    disabled: true,
    id: 'save-version',
  });
  configureActionButton(button, 'save-version', {
    attributes: { 'aria-label': 'must not override canonical metadata', 'data-save-hook': 'yes' },
  });
  assert.equal(button.id, 'save-version');
  assert.match(button.className, /existing-hook/);
  assert.equal(button.getAttribute('type'), 'submit');
  assert.equal(button.getAttribute('value'), 'commit');
  assert.equal(button.getAttribute('data-save-hook'), 'yes');
  assert.equal(button.getAttribute('aria-label'), 'Save version');
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  assert.equal(button.disabled, true);
  updateActionButton(button, { disabled: false, label: 'Save this version' });
  assert.equal(button.getAttribute('aria-label'), 'Save this version');
  assert.equal(button.getAttribute('aria-disabled'), null);
  assert.equal(button.disabled, false);
});

test('managed class transitions remove obsolete tone, presentation, and size while preserving hooks', () => {
  const button = fakeButton({
    attributes: { type: 'submit', value: 'commit' },
    className: 'button primary stable-hook command-control command-control--destructive',
    id: 'save-version',
  });
  configureActionButton(button, 'save-version', {
    attributes: { 'data-save-hook': 'yes' },
    className: 'transport-button command-control--destructive',
    presentation: 'icon-only',
    size: 'compact',
    tone: 'warning',
  });
  assert.deepEqual(button.className.split(/\s+/).filter((name) => name.startsWith('command-control')), [
    'command-control',
    'command-control--icon-only',
    'command-control--warning',
    'command-control--compact',
  ]);
  updateActionButton(button, { presentation: 'icon-plus-text', tone: 'default' });
  assert.deepEqual(button.className.split(/\s+/).filter((name) => name.startsWith('command-control')), [
    'command-control',
    'command-control--icon-plus-text',
    'command-control--default',
  ]);
  for (const external of ['button', 'primary', 'stable-hook', 'transport-button']) {
    assert.ok(button.className.split(/\s+/).includes(external));
  }
  assert.equal(button.id, 'save-version');
  assert.equal(button.getAttribute('type'), 'submit');
  assert.equal(button.getAttribute('value'), 'commit');
  assert.equal(button.getAttribute('data-save-hook'), 'yes');
  assert.equal(button.getAttribute('aria-label'), 'Save version');
  updateActionButton(button, { presentation: 'icon-plus-text', tone: 'default' });
  assert.equal(new Set(button.className.split(/\s+/)).size, button.className.split(/\s+/).length);
});

test('toolbar groups have an accessible name and render action entries', () => {
  const html = renderToolbarGroup('Transport', [
    { actionId: 'toggle-playback', options: { pressed: false } },
    'stop-playback',
  ]);
  assert.match(html, /role="group" aria-label="Transport"/);
  assert.equal((html.match(/<button/g) || []).length, 2);
});

test('save shortcut remains available from page, button, graph, range, select, and text input focus', () => {
  const targets = [
    background,
    fakeTarget({ tagName: 'BUTTON' }),
    fakeTarget({ role: 'button' }),
    fakeTarget({ tagName: 'INPUT', type: 'range' }),
    fakeTarget({ tagName: 'SELECT' }),
    fakeTarget({ tagName: 'INPUT', type: 'text' }),
  ];
  for (const target of targets) {
    assert.equal(shouldHandleSaveShortcut({ ctrlKey: true, key: 's', target }, noModal), true);
    assert.equal(shouldHandleSaveShortcut({ metaKey: true, key: 's', target }, noModal), true);
  }
});

test('application undo and redo run from command controls but text editors retain native history', () => {
  const button = fakeTarget({ tagName: 'BUTTON' });
  const range = fakeTarget({ tagName: 'INPUT', type: 'range' });
  const textInput = fakeTarget({ tagName: 'INPUT', type: 'text' });
  const textarea = fakeTarget({ tagName: 'TEXTAREA' });
  const contentEditable = fakeTarget({ contentEditable: true });
  for (const event of [
    { ctrlKey: true, key: 'z', target: button },
    { metaKey: true, key: 'Z', shiftKey: true, target: button },
    { ctrlKey: true, key: 'y', target: range },
  ]) assert.equal(shouldHandleUndoShortcut(event, noModal), true);
  for (const target of [textInput, textarea, contentEditable]) {
    assert.equal(isTextEditingTarget(target), true);
    assert.equal(shouldHandleUndoShortcut({ ctrlKey: true, key: 'z', target }, noModal), false);
    assert.equal(shouldHandleUndoShortcut({ ctrlKey: true, key: 'y', target }, noModal), false);
  }
});

test('unmodified editor commands stay out of buttons, graph nodes, inputs, selects, and sliders', () => {
  const interactiveTargets = [
    fakeTarget({ tagName: 'BUTTON' }),
    fakeTarget({ role: 'button' }),
    fakeTarget({ tagName: 'INPUT', type: 'text' }),
    fakeTarget({ tagName: 'INPUT', type: 'range' }),
    fakeTarget({ tagName: 'SELECT' }),
  ];
  for (const target of interactiveTargets) {
    for (const key of ['s', 'Delete', 'ArrowLeft', 'ArrowRight']) {
      assert.equal(shouldHandleUnmodifiedEditorShortcut({ key, target }, noModal), false);
    }
    assert.equal(shouldHandleUnmodifiedEditorShortcut({ code: 'Space', key: ' ', target }, noModal), false);
  }
  for (const key of ['s', 'Delete', 'ArrowLeft', 'ArrowRight']) {
    assert.equal(shouldHandleUnmodifiedEditorShortcut({ key, target: background }, noModal), true);
  }
  assert.equal(shouldHandleUnmodifiedEditorShortcut({ code: 'Space', key: ' ', target: background }, noModal), true);
});

test('modal dialogs and already-consumed events block the background command layer', () => {
  assert.equal(isModalOpen(openModal), true);
  for (const event of [
    { ctrlKey: true, key: 's', target: background },
    { ctrlKey: true, key: 'z', target: background },
    { code: 'Space', key: ' ', target: background },
  ]) {
    assert.equal(shouldHandleSaveShortcut(event, openModal), false);
    assert.equal(shouldHandleUndoShortcut(event, openModal), false);
    assert.equal(shouldHandleUnmodifiedEditorShortcut(event, openModal), false);
    assert.equal(shouldSuppressGlobalShortcut(event, openModal), true);
  }
  assert.equal(shouldHandleSaveShortcut({ ctrlKey: true, key: 's', target: background, defaultPrevented: true }, noModal), false);
  assert.equal(shouldHandleSaveShortcut({ ctrlKey: true, key: 's', target: background, isComposing: true }, noModal), false);
});

test('nested interactive descendants are recognized without suppressing their eligible modifier shortcuts', () => {
  const nestedSvg = { closest: (selector) => (selector.includes('button') ? { tagName: 'BUTTON' } : null) };
  assert.equal(isInteractiveElement(nestedSvg), true);
  assert.equal(shouldHandleSaveShortcut({ ctrlKey: true, key: 's', target: nestedSvg }, noModal), true);
  assert.equal(shouldSuppressGlobalShortcut({ ctrlKey: true, key: 's', target: nestedSvg }, noModal), false);
  assert.equal(shouldSuppressGlobalShortcut({ code: 'Space', key: ' ', target: nestedSvg }, noModal), true);
});
