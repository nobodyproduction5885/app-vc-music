import { resolveAction } from './actionCatalog.js';
import { renderIcon } from './iconRegistry.js';

const ATTRIBUTE_NAME = /^[A-Za-z_:][A-Za-z0-9_.:-]*$/;
const MANAGED_ATTRIBUTES = new Set([
  'aria-busy',
  'aria-disabled',
  'aria-keyshortcuts',
  'aria-label',
  'aria-pressed',
  'class',
  'data-action-id',
  'data-tooltip',
  'data-tooltip-shortcut',
  'disabled',
  'id',
  'type',
  'value',
]);
const INTERACTIVE_SELECTOR = [
  'button',
  'input',
  'textarea',
  'select',
  'a[href]',
  '[role="button"]',
  '[role="slider"]',
  '[contenteditable]:not([contenteditable="false"])',
  'summary',
].join(',');
const TEXT_EDITING_INPUT_TYPES = new Set([
  'date',
  'datetime-local',
  'email',
  'month',
  'number',
  'password',
  'search',
  'tel',
  'text',
  'time',
  'url',
  'week',
]);

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function assertAttributeName(name) {
  if (!ATTRIBUTE_NAME.test(name) || /^on/i.test(name) || name.toLowerCase() === 'style') {
    throw new Error(`Unsafe button attribute: ${name}`);
  }
  return name;
}

function renderAttribute(name, value) {
  assertAttributeName(name);
  if (value === false || value == null) return '';
  if (value === true) return ` ${name}`;
  return ` ${name}="${escapeHtml(value)}"`;
}

function mergeClassNames(...values) {
  return [...new Set(values.flatMap((value) => String(value || '').split(/\s+/)).filter(Boolean))].join(' ');
}

function unmanagedClassNames(...values) {
  return mergeClassNames(...values)
    .split(/\s+/)
    .filter((className) => className && className !== 'command-control' && !className.startsWith('command-control--'))
    .join(' ');
}

function actionContent(model) {
  const icon = model.icon ? renderIcon(model.icon) : '';
  if (model.presentation === 'icon-only') return icon;
  return `${icon}<span class="command-label">${escapeHtml(model.label)}</span>`;
}

export function buildActionButtonModel(actionId, options = {}) {
  const action = resolveAction(actionId, options);
  const pressed = action.isToggle ? Boolean(options.pressed ?? action.state === 'pressed') : null;
  const type = options.type || 'button';
  if (!['button', 'submit', 'reset'].includes(type)) throw new Error(`Unsupported button type: ${type}`);
  if (action.presentation === 'icon-only' && !action.icon) {
    throw new Error(`Icon-only action requires an icon: ${action.id}`);
  }

  const className = mergeClassNames(
    'command-control',
    `command-control--${action.presentation}`,
    `command-control--${action.tone}`,
    options.size && `command-control--${options.size}`,
    unmanagedClassNames(options.className),
  );
  const tooltip = options.tooltip === false ? null : String(options.tooltip ?? action.label);

  return Object.freeze({
    actionId: action.id,
    ariaDisabled: Boolean(options.ariaDisabled),
    busy: Boolean(options.busy),
    className,
    disabled: Boolean(options.disabled),
    icon: action.icon,
    id: options.id || null,
    label: action.label,
    pressed,
    presentation: action.presentation,
    shortcut: action.shortcut,
    tone: action.tone,
    tooltip,
    type,
    value: options.value ?? null,
  });
}

function actionButtonAttributes(model, options) {
  const customAttributes = options.attributes || {};
  const attributes = [];
  for (const [name, value] of Object.entries(customAttributes)) {
    assertAttributeName(name);
    if (!MANAGED_ATTRIBUTES.has(name.toLowerCase())) attributes.push(renderAttribute(name, value));
  }
  attributes.push(renderAttribute('type', model.type));
  attributes.push(renderAttribute('class', model.className));
  attributes.push(renderAttribute('data-action-id', model.actionId));
  attributes.push(renderAttribute('aria-label', model.label));
  if (model.id) attributes.push(renderAttribute('id', model.id));
  if (model.value !== null) attributes.push(renderAttribute('value', model.value));
  if (model.tooltip) attributes.push(renderAttribute('data-tooltip', model.tooltip));
  if (model.shortcut) {
    attributes.push(renderAttribute('data-tooltip-shortcut', model.shortcut));
    attributes.push(renderAttribute('aria-keyshortcuts', model.shortcut));
  }
  if (model.pressed !== null) attributes.push(renderAttribute('aria-pressed', String(model.pressed)));
  if (model.busy) attributes.push(renderAttribute('aria-busy', 'true'));
  if (model.ariaDisabled || model.disabled) attributes.push(renderAttribute('aria-disabled', 'true'));
  if (model.disabled) attributes.push(renderAttribute('disabled', true));
  return attributes.join('');
}

export function renderActionButton(actionId, options = {}) {
  const model = buildActionButtonModel(actionId, options);
  return `<button${actionButtonAttributes(model, options)}>${actionContent(model)}</button>`;
}

function resolveDocument(documentRef) {
  if (!documentRef?.createElement) throw new Error('A document with createElement() is required.');
  return documentRef;
}

export function createActionButton(documentRef, actionId, options = {}) {
  const documentObject = resolveDocument(documentRef);
  const template = documentObject.createElement('template');
  template.innerHTML = renderActionButton(actionId, options);
  return template.content.firstElementChild;
}

function setManagedAttribute(element, name, value) {
  if (value === false || value == null) element.removeAttribute(name);
  else if (value === true) element.setAttribute(name, '');
  else element.setAttribute(name, String(value));
}

export function configureActionButton(element, actionId, options = {}) {
  if (!element?.setAttribute || String(element.tagName || '').toLowerCase() !== 'button') {
    throw new Error('configureActionButton() requires a button element.');
  }
  const effectiveOptions = {
    ...options,
    className: unmanagedClassNames(element.className, options.className),
    disabled: options.disabled ?? Boolean(element.disabled),
    id: options.id ?? element.id ?? null,
    type: options.type ?? element.getAttribute('type') ?? 'button',
    value: options.value ?? element.getAttribute('value'),
  };
  const model = buildActionButtonModel(actionId, effectiveOptions);
  element.className = model.className;
  if (model.id) element.id = model.id;
  setManagedAttribute(element, 'type', model.type);
  setManagedAttribute(element, 'value', model.value);
  setManagedAttribute(element, 'data-action-id', model.actionId);
  setManagedAttribute(element, 'aria-label', model.label);
  setManagedAttribute(element, 'data-tooltip', model.tooltip);
  setManagedAttribute(element, 'data-tooltip-shortcut', model.shortcut);
  setManagedAttribute(element, 'aria-keyshortcuts', model.shortcut);
  setManagedAttribute(element, 'aria-pressed', model.pressed === null ? null : String(model.pressed));
  setManagedAttribute(element, 'aria-busy', model.busy ? 'true' : null);
  setManagedAttribute(element, 'aria-disabled', model.ariaDisabled || model.disabled ? 'true' : null);
  element.disabled = model.disabled;
  for (const [name, value] of Object.entries(options.attributes || {})) {
    assertAttributeName(name);
    if (!MANAGED_ATTRIBUTES.has(name.toLowerCase())) setManagedAttribute(element, name, value);
  }
  element.innerHTML = actionContent(model);
  return element;
}

export function updateActionButton(element, options = {}) {
  const actionId = element?.getAttribute?.('data-action-id');
  if (!actionId) throw new Error('updateActionButton() requires a configured action button.');
  return configureActionButton(element, actionId, options);
}

function normalizeToolbarEntries(entries) {
  if (!Array.isArray(entries)) throw new Error('Toolbar entries must be an array.');
  return entries.map((entry) => (typeof entry === 'string' ? { actionId: entry, options: {} } : entry));
}

export function renderToolbarGroup(label, entries, options = {}) {
  const className = mergeClassNames('command-toolbar-group', options.className);
  const id = options.id ? renderAttribute('id', options.id) : '';
  const buttons = normalizeToolbarEntries(entries)
    .map((entry) => renderActionButton(entry.actionId, entry.options || {}))
    .join('');
  return `<div${id} class="${escapeHtml(className)}" role="group" aria-label="${escapeHtml(label)}">${buttons}</div>`;
}

export function createToolbarGroup(documentRef, label, entries, options = {}) {
  const documentObject = resolveDocument(documentRef);
  const group = documentObject.createElement('div');
  group.className = mergeClassNames('command-toolbar-group', options.className);
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', String(label));
  if (options.id) group.id = options.id;
  for (const entry of normalizeToolbarEntries(entries)) {
    group.append(createActionButton(documentObject, entry.actionId, entry.options || {}));
  }
  return group;
}

export function isInteractiveElement(element) {
  if (!element || typeof element.closest !== 'function') return false;
  return Boolean(element.closest(INTERACTIVE_SELECTOR));
}

export function isTextEditingTarget(element) {
  if (!element || typeof element.closest !== 'function') return false;
  const target = element.closest('textarea, input, [contenteditable]:not([contenteditable="false"])');
  if (!target) return false;
  if (target.isContentEditable || target.matches?.('[contenteditable]:not([contenteditable="false"])')) return true;
  const tagName = String(target.tagName || '').toLowerCase();
  if (tagName === 'textarea') return true;
  if (tagName !== 'input') return false;
  return TEXT_EDITING_INPUT_TYPES.has(String(target.getAttribute?.('type') || 'text').toLowerCase());
}

export function isModalOpen(documentRef = globalThis.document) {
  return Boolean(documentRef?.querySelector?.('dialog[open]'));
}

function canHandleGlobalShortcut(event, documentRef) {
  return Boolean(event && !event.defaultPrevented && !event.isComposing && !isModalOpen(documentRef));
}

function hasCommandModifier(event) {
  return Boolean((event.ctrlKey || event.metaKey) && !event.altKey);
}

export function shouldHandleSaveShortcut(event, documentRef = globalThis.document) {
  return canHandleGlobalShortcut(event, documentRef)
    && hasCommandModifier(event)
    && String(event.key || '').toLowerCase() === 's';
}

export function shouldHandleUndoShortcut(event, documentRef = globalThis.document) {
  if (!canHandleGlobalShortcut(event, documentRef) || !hasCommandModifier(event) || isTextEditingTarget(event.target)) {
    return false;
  }
  return ['z', 'y'].includes(String(event.key || '').toLowerCase());
}

export function shouldHandleUnmodifiedEditorShortcut(event, documentRef = globalThis.document) {
  if (!canHandleGlobalShortcut(event, documentRef)
    || event.ctrlKey
    || event.metaKey
    || event.altKey
    || isInteractiveElement(event.target)) {
    return false;
  }
  const key = event.code === 'Space' ? 'Space' : String(event.key || '');
  return ['Space', 's', 'S', 'Delete', 'ArrowLeft', 'ArrowRight'].includes(key);
}

export function shouldSuppressGlobalShortcut(event, documentRef = globalThis.document) {
  return !shouldHandleSaveShortcut(event, documentRef)
    && !shouldHandleUndoShortcut(event, documentRef)
    && !shouldHandleUnmodifiedEditorShortcut(event, documentRef);
}
