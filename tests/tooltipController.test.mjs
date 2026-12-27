import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeTooltipPosition,
  createTooltipController,
  destroyTooltipController,
  initTooltipController,
} from '../src/ui/tooltipController.js';

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }

  addEventListener(type, listener, capture = false) {
    const entries = this.listeners.get(type) || [];
    entries.push({ capture: Boolean(capture), listener });
    this.listeners.set(type, entries);
  }

  removeEventListener(type, listener, capture = false) {
    const entries = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      entries.filter((entry) => entry.listener !== listener || entry.capture !== Boolean(capture)),
    );
  }

  emit(type, event = {}) {
    for (const { listener } of [...(this.listeners.get(type) || [])]) listener({ type, ...event });
  }
}

class FakeElement extends FakeEventTarget {
  constructor(tagName, rect = { bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 }) {
    super();
    this.attributes = new Map();
    this.children = [];
    this.className = '';
    this.hidden = false;
    this.id = '';
    this.isConnected = true;
    this.parent = null;
    this.rect = rect;
    this.style = {};
    this.tagName = tagName.toUpperCase();
    this.textContent = '';
  }

  append(...children) {
    for (const child of children) {
      child.parent = this;
      child.isConnected = true;
      this.children.push(child);
    }
  }

  closest(selector) {
    if (selector === '[data-tooltip]' && this.attributes.has('data-tooltip')) return this;
    return this.parent?.closest?.(selector) || null;
  }

  contains(node) {
    return node === this || this.children.some((child) => child.contains?.(node));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  getBoundingClientRect() {
    return this.rect;
  }

  remove() {
    this.isConnected = false;
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
}

class FakeDocument extends FakeEventTarget {
  constructor() {
    super();
    this.body = new FakeElement('body');
    this.documentElement = new FakeElement('html');
  }

  createElement(tagName) {
    const element = new FakeElement(tagName);
    if (tagName === 'div') element.rect = { bottom: 30, height: 30, left: 0, right: 120, top: 0, width: 120 };
    return element;
  }
}

class FakeWindow extends FakeEventTarget {
  constructor() {
    super();
    this.innerHeight = 200;
    this.innerWidth = 320;
    this.visualViewport = null;
  }
}

function fixture() {
  const document = new FakeDocument();
  const window = new FakeWindow();
  document.defaultView = window;
  const timers = new Map();
  let nextTimer = 1;
  let observer;
  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      observer = this;
    }
    disconnect() {
      this.disconnected = true;
    }
    observe() {
      this.observing = true;
    }
  }
  const options = {
    MutationObserver: FakeMutationObserver,
    clearTimeout: (id) => timers.delete(id),
    delay: 200,
    document,
    setTimeout: (callback) => {
      const id = nextTimer++;
      timers.set(id, callback);
      return id;
    },
    window,
  };
  return {
    document,
    flush() {
      const callbacks = [...timers.values()];
      timers.clear();
      for (const callback of callbacks) callback();
    },
    get observer() {
      return observer;
    },
    options,
    timers,
    window,
  };
}

function tooltipAnchor() {
  const anchor = new FakeElement('button', { bottom: 130, height: 30, left: 100, right: 140, top: 100, width: 40 });
  anchor.setAttribute('data-tooltip', 'Play');
  anchor.setAttribute('data-tooltip-shortcut', 'Space');
  return anchor;
}

test('tooltip positioning prefers above, flips below, and clamps to the viewport', () => {
  assert.deepEqual(
    computeTooltipPosition(
      { bottom: 130, height: 30, left: 100, right: 140, top: 100, width: 40 },
      { height: 30, width: 120 },
      { height: 200, width: 320 },
    ),
    { left: 60, placement: 'top', top: 62 },
  );
  assert.deepEqual(
    computeTooltipPosition(
      { bottom: 30, height: 20, left: 0, right: 20, top: 10, width: 20 },
      { height: 30, width: 120 },
      { height: 200, width: 320 },
    ),
    { left: 8, placement: 'bottom', top: 38 },
  );
  const edgePosition = computeTooltipPosition(
    { bottom: 190, height: 20, left: 290, right: 310, top: 170, width: 20 },
    { height: 60, width: 180 },
    { height: 200, width: 320 },
    { preferred: 'right' },
  );
  assert.equal(edgePosition.placement, 'left');
  assert.ok(edgePosition.left >= 8 && edgePosition.left + 180 <= 312);
  assert.ok(edgePosition.top >= 8 && edgePosition.top + 60 <= 192);
});

test('delegated hover and focus share one delayed tooltip node', () => {
  const state = fixture();
  const controller = createTooltipController(state.options);
  const anchor = tooltipAnchor();
  state.document.body.append(anchor);
  assert.equal(state.document.body.children.filter((child) => child.getAttribute('role') === 'tooltip').length, 1);
  state.document.emit('pointerover', { relatedTarget: null, target: anchor });
  assert.equal(controller.tooltip.hidden, true);
  assert.equal(state.timers.size, 1);
  state.flush();
  assert.equal(controller.tooltip.hidden, false);
  assert.equal(controller.tooltip.textContent, 'Play (Space)');
  assert.equal(controller.tooltip.getAttribute('data-placement'), 'top');
  state.document.emit('pointerout', { relatedTarget: null, target: anchor });
  assert.equal(controller.tooltip.hidden, true);
  state.document.emit('focusin', { target: anchor });
  assert.equal(state.timers.size, 1);
  controller.destroy();
});

test('Escape consumes the first dismissal and click, resize, and mutation clean up state', () => {
  const state = fixture();
  const controller = createTooltipController(state.options);
  const anchor = tooltipAnchor();
  state.document.body.append(anchor);
  controller.show(anchor);
  let prevented = false;
  let stopped = false;
  state.document.emit('keydown', {
    key: 'Escape',
    preventDefault: () => {
      prevented = true;
    },
    stopImmediatePropagation: () => {
      stopped = true;
    },
  });
  assert.equal(controller.tooltip.hidden, true);
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  controller.show(anchor);
  state.document.emit('click', { target: anchor });
  assert.equal(controller.tooltip.hidden, true);
  controller.show(anchor);
  state.window.emit('scroll');
  assert.equal(controller.tooltip.hidden, true);
  controller.show(anchor);
  state.window.emit('resize');
  assert.equal(controller.tooltip.hidden, true);
  controller.show(anchor);
  anchor.isConnected = false;
  state.observer.callback();
  assert.equal(controller.tooltip.hidden, true);
  controller.destroy();
  assert.equal(state.observer.disconnected, true);
  assert.equal(state.document.listeners.get('pointerover').length, 0);
});

test('focusout cancels pending and visible tooltips and long labels stay clamped', () => {
  const state = fixture();
  const controller = createTooltipController(state.options);
  const anchor = tooltipAnchor();
  anchor.setAttribute('data-tooltip', 'Render and download a deterministic stereo WAV with normalization');
  anchor.rect = { bottom: 190, height: 30, left: 290, right: 320, top: 160, width: 30 };
  state.document.body.append(anchor);
  state.document.emit('focusin', { target: anchor });
  assert.equal(controller.pendingAnchor, anchor);
  state.document.emit('focusout', { relatedTarget: null, target: anchor });
  assert.equal(controller.pendingAnchor, null);
  assert.equal(controller.tooltip.hidden, true);
  controller.tooltip.rect = { bottom: 60, height: 60, left: 0, right: 400, top: 0, width: 400 };
  controller.show(anchor);
  assert.match(controller.tooltip.textContent, /deterministic stereo WAV/);
  assert.equal(controller.tooltip.style.left, '8px');
  state.document.emit('focusout', { relatedTarget: null, target: anchor });
  assert.equal(controller.tooltip.hidden, true);
  controller.destroy();
});

test('init is singleton per document and explicit teardown permits a fresh controller', () => {
  const state = fixture();
  const first = initTooltipController(state.options);
  const second = initTooltipController(state.options);
  assert.equal(first, second);
  assert.equal(state.document.body.children.length, 1);
  assert.equal(destroyTooltipController(state.document), true);
  assert.equal(destroyTooltipController(state.document), false);
  const third = initTooltipController(state.options);
  assert.notEqual(third, first);
  assert.equal(state.document.body.children.length, 1);
  destroyTooltipController(state.document);
});
