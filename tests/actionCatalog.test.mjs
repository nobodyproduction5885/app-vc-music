import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACTION_BY_ID,
  ACTION_CATALOG,
  ACTION_IDS,
  getAction,
  listActionsByPresentation,
  resolveAction,
} from '../src/ui/actionCatalog.js';

test('action catalog is the complete, unique 49-action command contract', () => {
  assert.equal(ACTION_CATALOG.length, 49);
  assert.equal(new Set(ACTION_IDS).size, 49);
  assert.equal(Object.keys(ACTION_BY_ID).length, 49);
  assert.equal(listActionsByPresentation('icon-only').length, 18);
  assert.equal(listActionsByPresentation('icon-plus-text').length, 17);
  assert.equal(listActionsByPresentation('text-only-exception').length, 14);
});

test('text-only exceptions are documented and icon actions name an icon', () => {
  for (const action of ACTION_CATALOG) {
    if (action.presentation === 'text-only-exception') {
      assert.equal(action.icon, null, action.id);
      assert.ok(action.exceptionRationale, action.id);
    } else {
      assert.ok(action.icon, action.id);
      assert.equal(action.exceptionRationale, null, action.id);
    }
  }
});

test('resolved actions interpolate context and expose canonical toggle state', () => {
  assert.equal(resolveAction('delete-track', { context: { trackName: 'Drums & Bass' } }).label, 'Delete Drums & Bass');
  assert.deepEqual(
    {
      icon: resolveAction('toggle-track-mute', { context: { trackName: 'Drums' }, pressed: true }).icon,
      label: resolveAction('toggle-track-mute', { context: { trackName: 'Drums' }, pressed: true }).label,
      state: resolveAction('toggle-track-mute', { context: { trackName: 'Drums' }, pressed: true }).state,
    },
    { icon: 'volume', label: 'Unmute Drums', state: 'pressed' },
  );
  assert.equal(resolveAction('toggle-playback', { pressed: false }).label, 'Play');
  assert.equal(resolveAction('toggle-playback', { state: 'pressed' }).label, 'Pause');
});

test('catalog data is immutable and unknown actions, states, and presentations fail closed', () => {
  assert.ok(Object.isFrozen(ACTION_CATALOG));
  assert.ok(Object.isFrozen(getAction('toggle-playback')));
  assert.ok(Object.isFrozen(getAction('toggle-playback').states));
  assert.throws(() => getAction('does-not-exist'), /Unknown action/);
  assert.throws(() => resolveAction('stop-playback', { state: 'pressed' }), /Unknown stop-playback state/);
  assert.throws(() => resolveAction('stop-playback', { presentation: 'mystery' }), /Unknown presentation/);
});

test('clip edit operations retain stable IDs but expose visible labels', () => {
  for (const id of ['duplicate-clip', 'split-clip', 'delete-clip']) {
    assert.equal(ACTION_BY_ID[id].presentation, 'icon-plus-text');
  }
});
