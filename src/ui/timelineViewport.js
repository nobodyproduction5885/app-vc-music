// Pure viewport geometry for non-destructive playhead following.
export function centeredTimelineScrollLeft(playheadPixels, viewportWidth, trackLabelWidth, scrollWidth) {
  if (![playheadPixels, viewportWidth, trackLabelWidth, scrollWidth].every(Number.isFinite)) return 0;
  const available = Math.max(0, viewportWidth - Math.max(0, trackLabelWidth));
  const maximum = Math.max(0, scrollWidth - viewportWidth);
  return Math.min(maximum, Math.max(0, playheadPixels - available / 2));
}

export function canSplitAtPlayhead(clip, playhead, minimumDuration = 0.01) {
  if (!clip || ![clip.start, clip.duration, playhead, minimumDuration].every(Number.isFinite)
      || clip.start < 0 || clip.duration <= 0 || minimumDuration <= 0) return false;
  const relative = playhead - clip.start;
  return relative >= minimumDuration && relative <= clip.duration - minimumDuration;
}

export function shouldSuspendTimelineFollow({
  scroller,
  currentScroller,
  isPlaying,
  followEnabled,
  programmaticScrollLeft,
}) {
  return Boolean(scroller?.isConnected
    && scroller === currentScroller
    && isPlaying && followEnabled
    && isUserTimelineScroll(scroller.scrollLeft, programmaticScrollLeft));
}

export function isUserTimelineScroll(actualLeft, lastProgrammaticLeft, tolerance = 2) {
  if (!Number.isFinite(actualLeft) || !Number.isFinite(lastProgrammaticLeft)) return true;
  return Math.abs(actualLeft - lastProgrammaticLeft) > tolerance;
}
