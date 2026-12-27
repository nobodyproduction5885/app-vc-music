import test from 'node:test';
import assert from 'node:assert/strict';

import { formatMixerValue, previewTrackMixerValue } from '../src/ui/trackMixerFeedback.js';

test('volume previews the exact two-decimal committed linear gain range', () => {
  assert.equal(formatMixerValue('0.70', 'gain'), '0.70');
  assert.equal(formatMixerValue('2.5', 'gain'), '2.00');
  assert.equal(formatMixerValue('-0.3', 'gain'), '0.00');
});

test('pan previews left, center and right while respecting the saved domain', () => {
  assert.equal(formatMixerValue('-0.20', 'pan'), '-0.20');
  assert.equal(formatMixerValue('0', 'pan'), '0.00');
  assert.equal(formatMixerValue('1.8', 'pan'), '1.00');
});

test('invalid preview inputs fail safely without changing any displayed value', () => {
  assert.equal(formatMixerValue('', 'gain'), null);
  assert.equal(formatMixerValue('Infinity', 'pan'), null);
  assert.equal(formatMixerValue('nonsense', 'gain'), null);
  assert.throws(() => formatMixerValue('0.5', 'unknown'), /Unknown mixer/);
  assert.equal(previewTrackMixerValue({ value: '0.8', closest: () => null }, 'gain'), false);
});

test('an input preview changes only the targeted readout in its own track row', () => {
  const a = { gain: { textContent: '1.00' }, pan: { textContent: '0.00' } };
  const b = { gain: { textContent: '1.00' }, pan: { textContent: '0.00' } };
  function inputFor(readouts, value) {
    return {
      value,
      closest(selector) {
        assert.equal(selector, '[data-track-row]');
        return {
          querySelector(query) {
            return query === '[data-track-gain-readout]' ? readouts.gain
              : query === '[data-track-pan-readout]' ? readouts.pan : null;
          },
        };
      },
    };
  }
  const input = inputFor(a, '0.70');
  assert.equal(previewTrackMixerValue(input, 'gain'), true);
  assert.equal(a.gain.textContent, '0.70');
  assert.equal(a.pan.textContent, '0.00');
  assert.equal(b.gain.textContent, '1.00');
  input.value = '-0.20';
  assert.equal(previewTrackMixerValue(input, 'pan'), true);
  assert.equal(a.pan.textContent, '-0.20');
  assert.equal(b.pan.textContent, '0.00');
});
