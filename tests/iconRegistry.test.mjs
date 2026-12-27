import test from 'node:test';
import assert from 'node:assert/strict';

import { ACTION_CATALOG } from '../src/ui/actionCatalog.js';
import { ICON_KEYS, ICON_REGISTRY, getIcon, renderIcon } from '../src/ui/iconRegistry.js';

test('every catalog icon resolves through the shared registry', () => {
  const catalogIcons = new Set(ACTION_CATALOG.map((action) => action.icon).filter(Boolean));
  for (const icon of catalogIcons) assert.ok(ICON_KEYS.includes(icon), icon);
  assert.equal(new Set(ICON_KEYS).size, ICON_KEYS.length);
  assert.ok(Object.isFrozen(ICON_REGISTRY));
});

test('rendered icons inherit color and stay hidden from assistive technology', () => {
  const rendered = renderIcon('play', { className: 'test-icon', size: 18 });
  assert.match(rendered, /^<svg/);
  assert.match(rendered, /stroke="currentColor"/);
  assert.match(rendered, /aria-hidden="true"/);
  assert.match(rendered, /focusable="false"/);
  assert.match(rendered, /width="18" height="18"/);
  assert.doesNotMatch(rendered, /<title>/);
});

test('icon rendering escapes attributes and rejects unknown keys', () => {
  assert.match(renderIcon('stop', { className: '\"><script>' }), /class="&quot;&gt;&lt;script&gt;"/);
  assert.equal(getIcon('save'), ICON_REGISTRY.save);
  assert.throws(() => getIcon('unknown-icon'), /Unknown icon/);
});
