import test from 'node:test';
import assert from 'node:assert/strict';
import { canSplitAtPlayhead, centeredTimelineScrollLeft, isUserTimelineScroll, shouldSuspendTimelineFollow } from '../src/ui/timelineViewport.js';

test('playhead follows center of the usable audio viewport with edge clamps', () => {
  assert.equal(centeredTimelineScrollLeft(1000, 1000, 200, 2400), 600);
  assert.equal(centeredTimelineScrollLeft(0, 1000, 200, 2400), 0);
  assert.equal(centeredTimelineScrollLeft(2400, 1000, 200, 2400), 1400);
  assert.equal(centeredTimelineScrollLeft(400, 1000, 200, 800), 0);
  assert.equal(centeredTimelineScrollLeft(NaN, 1000, 200, 2400), 0);
});

test('small programmatic scroll rounding is not mistaken for manual navigation', () => {
  assert.equal(isUserTimelineScroll(251, 250), false);
  assert.equal(isUserTimelineScroll(260, 250), true);
  assert.equal(isUserTimelineScroll(260, null), true);
});

test('split toolbar eligibility follows seek position and domain boundaries', () => {
  const clip = { start: 4, duration: 2 };
  assert.equal(canSplitAtPlayhead(clip, 4), false);
  assert.equal(canSplitAtPlayhead(clip, 4.02), true);
  assert.equal(canSplitAtPlayhead(clip, 5), true);
  assert.equal(canSplitAtPlayhead(clip, 5.98), true);
  // Match the strict domain minimum duration, including floating point boundaries.
  assert.equal(canSplitAtPlayhead(clip, 4.01), false);
  assert.equal(canSplitAtPlayhead(clip, 5.99), false);
  assert.equal(canSplitAtPlayhead(clip, 6), false);
  assert.equal(canSplitAtPlayhead(null, 5), false);
  assert.equal(canSplitAtPlayhead(clip, NaN), false);
  assert.equal(canSplitAtPlayhead({ start: 0, duration: 0.01 }, 0.005), false);
});

test('keyboard zoom rerender ignores detached old-timeline scroll events', () => {
  const detachedOldTimeline = { isConnected: false, scrollLeft: 0 };
  const currentTimeline = { isConnected: true, scrollLeft: 125 };
  const state = {
    currentScroller: currentTimeline,
    isPlaying: true,
    followEnabled: true,
    programmaticScrollLeft: 125,
  };
  assert.equal(shouldSuspendTimelineFollow({ ...state, scroller: detachedOldTimeline }), false);
  assert.equal(shouldSuspendTimelineFollow({
    ...state,
    scroller: { isConnected: true, scrollLeft: 0 },
  }), false, 'connected but obsolete timelines must be ignored');
  assert.equal(shouldSuspendTimelineFollow({ ...state, scroller: currentTimeline }), false,
    'programmatic scroll restoration must preserve Follow');
});

test('active user timeline scrolling still suspends Follow when playing', () => {
  const scroller = { isConnected: true, scrollLeft: 180 };
  const state = {
    scroller, currentScroller: scroller, isPlaying: true,
    followEnabled: true, programmaticScrollLeft: 110,
  };
  assert.equal(shouldSuspendTimelineFollow(state), true);
  assert.equal(shouldSuspendTimelineFollow({ ...state, followEnabled: false }), false);
  assert.equal(shouldSuspendTimelineFollow({ ...state, isPlaying: false }), false);
  assert.equal(shouldSuspendTimelineFollow({
    ...state, scroller: { isConnected: false, scrollLeft: 180 },
  }), false);
});
