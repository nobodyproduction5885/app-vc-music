export function consumePendingFocus(root, snapshot) {
  const selector = root?.dataset?.pendingFocus ?? null;
  if (root?.dataset) delete root.dataset.pendingFocus;
  if (!selector || !snapshot) return null;
  const replacement = root.querySelector?.(selector) ?? null;
  if (!replacement) return null;
  replacement.focus({ preventScroll: true });
  if (snapshot.selectionStart !== null && typeof replacement.setSelectionRange === 'function') {
    replacement.setSelectionRange(snapshot.selectionStart, snapshot.selectionEnd);
  }
  return replacement;
}
