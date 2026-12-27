import { assertStemImportChoice, planStemImport } from '../domain/stemImport.js';
import { naturalStemSort } from '../domain/timelineEditing.js';
import { renderActionButton } from './iconControls.js';

export function renderStemImportDialog(plan, count) {
  return `<div class="dialog-form">
    <h2 id="stem-import-title">Import aligned stems</h2>
    <p id="stem-import-description">${count} stem${count === 1 ? '' : 's'} will each get a track and start at 0:00.</p>
    <p>${plan.canReplace
    ? 'The three untouched starter tracks can be replaced. The original saved version will remain in history.'
    : 'Existing tracks are protected and will be kept. You can append the stems or cancel.'}</p>
    <div class="stem-import-choices">
      ${plan.canReplace ? renderActionButton('replace-starter-tracks', { id: 'stem-import-replace', className: 'button primary' }) : ''}
      ${renderActionButton('append-stem-tracks', { id: 'stem-import-append', className: 'button' })}
      ${renderActionButton('cancel-dialog', { id: 'stem-import-cancel', className: 'button ghost' })}
    </div>
  </div>`;
}

export function requestStemImportChoice(plan, count, documentRef = document) {
  const dialog = documentRef.createElement('dialog');
  dialog.id = 'stem-import-dialog';
  dialog.setAttribute('aria-labelledby', 'stem-import-title');
  dialog.setAttribute('aria-describedby', 'stem-import-description');
  dialog.innerHTML = renderStemImportDialog(plan, count);
  documentRef.body.append(dialog);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      documentRef.querySelector('#import-stems')?.focus({ preventScroll: true });
      resolve(choice);
    };
    for (const choice of ['replace', 'append', 'cancel']) {
      dialog.querySelector(`#stem-import-${choice}`)?.addEventListener('click', () => finish(choice));
    }
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish('cancel'); });
    dialog.addEventListener('close', () => finish('cancel'));
    dialog.showModal();
    dialog.querySelector('#stem-import-cancel').focus();
  });
}

export async function runStemImport({ files, getRepository, choose = requestStemImportChoice, prepare, apply }) {
  if (!files.length) return false;
  const plan = planStemImport(getRepository());
  const choice = await choose(plan, files.length);
  // Cancellation happens before hashing, decoding, source storage or mutation.
  if (choice === 'cancel') return false;
  assertStemImportChoice(getRepository(), plan, choice);
  const prepared = await prepare(naturalStemSort(files));
  return apply(prepared, plan, choice);
}
