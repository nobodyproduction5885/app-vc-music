const controllers = new WeakMap();
const TOOLTIP_SELECTOR = '[data-tooltip]';

function clamp(value, minimum, maximum) {
  return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
}

function viewportBounds(viewport) {
  const left = Number(viewport?.offsetLeft ?? viewport?.left ?? 0);
  const top = Number(viewport?.offsetTop ?? viewport?.top ?? 0);
  const width = Number(viewport?.width ?? viewport?.innerWidth ?? 0);
  const height = Number(viewport?.height ?? viewport?.innerHeight ?? 0);
  return { bottom: top + height, height, left, right: left + width, top, width };
}

export function computeTooltipPosition(anchorRect, tooltipRect, viewport, options = {}) {
  const gap = Number(options.gap ?? 8);
  const margin = Number(options.margin ?? 8);
  const preferred = options.preferred || 'top';
  const bounds = viewportBounds(viewport);
  const width = Number(tooltipRect.width || 0);
  const height = Number(tooltipRect.height || 0);
  const centerX = anchorRect.left + anchorRect.width / 2;
  const centerY = anchorRect.top + anchorRect.height / 2;
  const candidates = {
    top: { left: centerX - width / 2, top: anchorRect.top - height - gap },
    bottom: { left: centerX - width / 2, top: anchorRect.bottom + gap },
    left: { left: anchorRect.left - width - gap, top: centerY - height / 2 },
    right: { left: anchorRect.right + gap, top: centerY - height / 2 },
  };
  const fits = {
    top: candidates.top.top >= bounds.top + margin,
    bottom: candidates.bottom.top + height <= bounds.bottom - margin,
    left: candidates.left.left >= bounds.left + margin,
    right: candidates.right.left + width <= bounds.right - margin,
  };
  const opposite = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
  const fallbackOrder = [preferred, opposite[preferred], 'top', 'bottom', 'right', 'left'];
  const placement = fallbackOrder.find((candidate) => candidates[candidate] && fits[candidate]) || preferred;
  const candidate = candidates[placement] || candidates.top;
  return Object.freeze({
    left: clamp(candidate.left, bounds.left + margin, bounds.right - width - margin),
    placement,
    top: clamp(candidate.top, bounds.top + margin, bounds.bottom - height - margin),
  });
}

function closestTooltipAnchor(target) {
  return typeof target?.closest === 'function' ? target.closest(TOOLTIP_SELECTOR) : null;
}

function normalizeOptions(optionsOrDocument = {}) {
  if (optionsOrDocument?.createElement) return { document: optionsOrDocument };
  return optionsOrDocument || {};
}

export function createTooltipController(optionsOrDocument = {}) {
  const options = normalizeOptions(optionsOrDocument);
  const documentRef = options.document ?? globalThis.document;
  const windowRef = options.window ?? documentRef?.defaultView ?? globalThis.window;
  if (!documentRef?.createElement || !documentRef?.body) throw new Error('Tooltip controller requires a document body.');
  if (!windowRef?.addEventListener) throw new Error('Tooltip controller requires a window event target.');

  const delay = Math.max(0, Number(options.delay ?? 400));
  const scheduleTimeout = options.setTimeout ?? windowRef.setTimeout?.bind(windowRef) ?? globalThis.setTimeout;
  const cancelTimeout = options.clearTimeout ?? windowRef.clearTimeout?.bind(windowRef) ?? globalThis.clearTimeout;
  const MutationObserverClass = options.MutationObserver ?? windowRef.MutationObserver ?? globalThis.MutationObserver;
  const tooltip = documentRef.createElement('div');
  tooltip.id = options.id || 'command-tooltip';
  tooltip.className = options.className || 'command-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;
  documentRef.body.append(tooltip);

  let activeAnchor = null;
  let pendingAnchor = null;
  let timer = null;
  let destroyed = false;

  function clearTimer() {
    if (timer !== null) cancelTimeout(timer);
    timer = null;
    pendingAnchor = null;
  }

  function hide() {
    clearTimer();
    activeAnchor = null;
    tooltip.hidden = true;
    tooltip.textContent = '';
    tooltip.removeAttribute('data-placement');
  }

  function show(anchor) {
    clearTimer();
    if (destroyed || !anchor || anchor.isConnected === false) return false;
    const label = anchor.getAttribute?.('data-tooltip');
    if (!label) return false;
    const shortcut = anchor.getAttribute?.('data-tooltip-shortcut');
    tooltip.textContent = shortcut ? `${label} (${shortcut})` : label;
    tooltip.hidden = false;
    activeAnchor = anchor;
    const anchorRect = anchor.getBoundingClientRect();
    const tooltipRect = tooltip.getBoundingClientRect();
    const viewport = windowRef.visualViewport || windowRef;
    const position = computeTooltipPosition(anchorRect, tooltipRect, viewport, options);
    tooltip.style.left = `${position.left}px`;
    tooltip.style.top = `${position.top}px`;
    tooltip.setAttribute('data-placement', position.placement);
    return true;
  }

  function schedule(anchor, scheduleOptions = {}) {
    if (destroyed || !anchor || anchor.isConnected === false) return;
    if (activeAnchor === anchor) return;
    clearTimer();
    pendingAnchor = anchor;
    if (scheduleOptions.immediate || delay === 0) show(anchor);
    else {
      timer = scheduleTimeout(() => {
        timer = null;
        const next = pendingAnchor;
        pendingAnchor = null;
        show(next);
      }, delay);
    }
  }

  function onPointerOver(event) {
    const anchor = closestTooltipAnchor(event.target);
    if (!anchor || anchor.contains?.(event.relatedTarget)) return;
    schedule(anchor);
  }

  function onPointerOut(event) {
    const anchor = closestTooltipAnchor(event.target);
    if (!anchor || anchor.contains?.(event.relatedTarget)) return;
    if (anchor === activeAnchor || anchor === pendingAnchor) hide();
  }

  function onFocusIn(event) {
    const anchor = closestTooltipAnchor(event.target);
    if (anchor) schedule(anchor);
  }

  function onFocusOut(event) {
    const anchor = closestTooltipAnchor(event.target);
    if (anchor && (anchor === activeAnchor || anchor === pendingAnchor)) hide();
  }

  function onKeyDown(event) {
    if (event.key !== 'Escape' || (!activeAnchor && !pendingAnchor)) return;
    hide();
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
  }

  const documentListeners = [
    ['pointerover', onPointerOver, false],
    ['pointerout', onPointerOut, false],
    ['focusin', onFocusIn, false],
    ['focusout', onFocusOut, false],
    ['keydown', onKeyDown, true],
    ['click', hide, true],
    ['close', hide, true],
    ['cancel', hide, true],
  ];
  for (const [type, listener, capture] of documentListeners) documentRef.addEventListener(type, listener, capture);
  windowRef.addEventListener('scroll', hide, true);
  windowRef.addEventListener('resize', hide);

  const observer = MutationObserverClass
    ? new MutationObserverClass(() => {
        if (activeAnchor?.isConnected === false || pendingAnchor?.isConnected === false) hide();
      })
    : null;
  observer?.observe(documentRef.documentElement, { childList: true, subtree: true });

  function destroy() {
    if (destroyed) return;
    hide();
    destroyed = true;
    observer?.disconnect();
    for (const [type, listener, capture] of documentListeners) documentRef.removeEventListener(type, listener, capture);
    windowRef.removeEventListener('scroll', hide, true);
    windowRef.removeEventListener('resize', hide);
    tooltip.remove();
  }

  return Object.freeze({
    destroy,
    get destroyed() {
      return destroyed;
    },
    get activeAnchor() {
      return activeAnchor;
    },
    get pendingAnchor() {
      return pendingAnchor;
    },
    hide,
    schedule,
    show,
    tooltip,
  });
}

export function initTooltipController(optionsOrDocument = {}) {
  const options = normalizeOptions(optionsOrDocument);
  const documentRef = options.document ?? globalThis.document;
  if (!documentRef) throw new Error('Tooltip controller requires a document.');
  const current = controllers.get(documentRef);
  if (current && !current.destroyed) return current;
  const controller = createTooltipController(options);
  controllers.set(documentRef, controller);
  return controller;
}

export function destroyTooltipController(documentRef = globalThis.document) {
  const controller = controllers.get(documentRef);
  if (!controller) return false;
  controller.destroy();
  controllers.delete(documentRef);
  return true;
}
