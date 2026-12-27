import { configureActionButton } from './iconControls.js';

export function replaceLegacyMergeButton(documentRef, onGranularMerge) {
  const mergeButton = documentRef?.querySelector?.('#preview-merge:not([data-version-lab-merge])');
  if (!mergeButton) return null;
  const activeElement = documentRef.activeElement;
  const hadFocus = activeElement === mergeButton || Boolean(mergeButton.contains?.(activeElement));
  const replacement = mergeButton.cloneNode(true);
  configureActionButton(replacement, 'merge-changes', {
    attributes: { 'data-version-lab-merge': 'true' },
    className: replacement.className,
    id: 'preview-merge',
  });
  replacement.removeAttribute('title');
  mergeButton.replaceWith(replacement);
  replacement.addEventListener('click', onGranularMerge);
  if (hadFocus) replacement.focus({ preventScroll: true });
  return replacement;
}
