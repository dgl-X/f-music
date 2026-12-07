// Presentation helpers only. User and server messages are always plain text.
let dialogSequence = 0;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

export function showToast(message, { kind = 'info', duration = 6000, actionLabel, onAction } = {}) {
  let region = document.querySelector('#ui-toast-region');
  if (!region) {
    region = element('div', 'ui-toast-region');
    region.id = 'ui-toast-region';
    region.setAttribute('aria-label', 'Уведомления');
    document.body.append(region);
  }
  const toast = element('div', `ui-toast ui-toast-${['info', 'success', 'error'].includes(kind) ? kind : 'info'}`);
  const text = element('span', 'ui-toast-message', message);
  text.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  toast.append(text);
  let timer;
  const dismiss = () => { clearTimeout(timer); toast.remove(); };
  const schedule = () => {
    clearTimeout(timer);
    if (toast.contains(document.activeElement) || toast.matches(':hover')) return;
    if (duration > 0) timer = setTimeout(dismiss, duration);
  };
  if (actionLabel && typeof onAction === 'function') {
    const action = element('button', 'ui-toast-action', actionLabel);
    action.type = 'button';
    action.onclick = async () => {
      action.disabled = true;
      try { await onAction(); dismiss(); }
      catch (error) { action.disabled = false; showToast(error.message || 'Не удалось выполнить действие', { kind: 'error' }); }
    };
    toast.append(action);
  }
  const close = element('button', 'ui-toast-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Закрыть уведомление');
  close.onclick = dismiss;
  toast.append(close);
  toast.addEventListener('mouseenter', () => clearTimeout(timer));
  toast.addEventListener('mouseleave', schedule);
  toast.addEventListener('focusin', () => clearTimeout(timer));
  toast.addEventListener('focusout', event => { if (!toast.contains(event.relatedTarget)) schedule(); });
  region.append(toast);
  // Avoid an ever-growing overlay when several requests fail at once.
  while (region.children.length > 3) region.firstElementChild.remove();
  schedule();
  return dismiss;
}

function createDialog(title, message) {
  const opener = document.activeElement;
  const dialog = element('dialog', 'ui-dialog');
  const form = element('form', 'ui-dialog-form');
  const heading = element('h2', 'ui-dialog-title', title);
  heading.id = `ui-dialog-title-${++dialogSequence}`;
  dialog.setAttribute('aria-labelledby', heading.id);
  form.append(heading);
  if (message) {
    const description = element('p', 'ui-dialog-message', message);
    description.id = `ui-dialog-description-${dialogSequence}`;
    dialog.setAttribute('aria-describedby', description.id);
    form.append(description);
  }
  const actions = element('div', 'ui-dialog-actions');
  const cancel = element('button', 'secondary', 'Отмена');
  cancel.type = 'button';
  const submit = element('button', 'primary');
  submit.type = 'submit';
  actions.append(cancel, submit);
  dialog.append(form);
  let result = null;
  const finished = new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (opener?.isConnected && typeof opener.focus === 'function') opener.focus();
      resolve(result);
    }, { once: true });
  });
  const finish = value => { result = value; dialog.close(); };
  cancel.onclick = () => finish(null);
  dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
  const open = focus => {
    form.append(actions);
    document.body.append(dialog);
    dialog.showModal();
    focus.focus();
  };
  return { dialog, form, cancel, submit, finish, finished, open };
}

export function promptText({ title, label, value = '', submitLabel = 'Сохранить', minLength = 1, maxLength = 200 }) {
  const ui = createDialog(title);
  const fieldLabel = element('label', 'ui-dialog-label', label);
  const input = element('input', 'ui-dialog-input');
  input.type = 'text';
  input.value = String(value);
  input.required = true;
  input.maxLength = maxLength;
  fieldLabel.append(input);
  ui.form.append(fieldLabel);
  ui.submit.textContent = submitLabel;
  input.addEventListener('input', () => input.setCustomValidity(''));
  ui.form.onsubmit = event => {
    event.preventDefault();
    const trimmed = input.value.trim();
    if (trimmed.length < minLength) {
      input.setCustomValidity(minLength > 1 ? `Введите не менее ${minLength} символов` : 'Введите название');
      input.reportValidity();
      return;
    }
    if (trimmed.length > maxLength) {
      input.setCustomValidity(`Не более ${maxLength} символов`);
      input.reportValidity();
      return;
    }
    ui.finish(trimmed);
  };
  ui.open(input);
  input.select();
  return ui.finished;
}

export async function confirmAction({ title, message, confirmLabel = 'Подтвердить', danger = false }) {
  const ui = createDialog(title, message);
  ui.submit.textContent = confirmLabel;
  if (danger) ui.submit.classList.add('danger');
  ui.form.onsubmit = event => { event.preventDefault(); ui.finish(true); };
  ui.open(danger ? ui.cancel : ui.submit);
  return (await ui.finished) === true;
}

/** Name existing dialogs and forms without replacing their handlers or lifecycle. */
export function enhanceInterface(root = document.body) {
  const enhance = node => {
    if (!(node instanceof Element)) return;
    const dialogs = [...(node.matches('dialog') ? [node] : []), ...node.querySelectorAll('dialog')];
    for (const dialog of dialogs) {
      if (!dialog.hasAttribute('aria-label') && !dialog.hasAttribute('aria-labelledby')) {
        dialog.setAttribute('aria-label', dialog.querySelector('.dialog-title,h2,h1')?.textContent || 'Настройки');
      }
    }
    for (const error of [...(node.matches('.error') ? [node] : []), ...node.querySelectorAll('.error')]) {
      error.setAttribute('role','alert');
    }
  };
  enhance(root);
  const observer = new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(enhance)));
  observer.observe(root, {childList:true,subtree:true});
  return () => observer.disconnect();
}
