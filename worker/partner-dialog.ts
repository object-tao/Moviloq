import { createHash } from "node:crypto";
import type { Label } from "./ops-fields";
import { h, t, type FormView } from "./ops-view";

const script = `(() => {
  const dialog = document.querySelector('#partner-dialog');
  if (!dialog || typeof dialog.showModal !== 'function') return;
  const content = dialog.querySelector('[data-dialog-content]');
  const title = dialog.querySelector('h2');
  const alert = dialog.querySelector('[role="alert"]');
  const close = dialog.querySelector('[data-dialog-close]');
  let opener, loading, saving = false;

  function showError(message) {
    alert.textContent = message;
    alert.hidden = false;
    alert.focus();
  }

  document.addEventListener('click', async (event) => {
    const trigger = event.target.closest('a[data-partner-dialog]');
    if (!trigger || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    opener = trigger;
    title.textContent = trigger.textContent.trim();
    alert.hidden = true;
    content.textContent = dialog.dataset.loading;
    dialog.showModal();
    const controller = new AbortController();
    loading = controller;
    try {
      const response = await fetch(trigger.href, { headers: { Accept: 'application/json' }, signal: controller.signal });
      const result = await response.json();
      if (!response.ok) {
        content.replaceChildren();
        return showError(result.message || dialog.dataset.failed);
      }
      if (!dialog.open) return;
      title.textContent = result.title;
      content.innerHTML = result.form;
      content.querySelector('input:not([type="hidden"]), select, textarea, button')?.focus();
    } catch (error) {
      if (error.name !== 'AbortError') {
        content.replaceChildren();
        showError(dialog.dataset.failed);
      }
    }
  });

  close.addEventListener('click', () => { if (!saving) dialog.close(); });
  dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    loading?.abort();
    content.replaceChildren();
    opener?.focus();
  });

  dialog.addEventListener('submit', async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    if (saving) return;
    saving = true;
    alert.hidden = true;
    const fields = new FormData(form);
    const button = form.querySelector('button[type="submit"]');
    const original = button.textContent;
    button.textContent = dialog.dataset.saving;
    button.disabled = close.disabled = true;
    let saved = false;
    try {
      const response = await fetch(form.action, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: form.enctype === 'multipart/form-data' ? fields : new URLSearchParams(fields),
      });
      const result = await response.json();
      if (!response.ok || !result.saved) return showError(result.message || dialog.dataset.failed);
      const current = new URL(result.redirect || window.location.href, window.location.href);
      if (current.origin !== window.location.origin) return showError(dialog.dataset.failed);
      current.searchParams.set('saved', '1');
      window.location.assign(current);
      saved = true;
    } catch {
      showError(dialog.dataset.uncertain);
    } finally {
      if (!saved) {
        saving = false;
        button.textContent = original;
        button.disabled = close.disabled = false;
      }
    }
  });
})();`;

export const partnerDialogHash = `sha256-${createHash("sha256").update(script).digest("base64")}`;

export function dialogLink(v: FormView, url: string, caption: Label, className = "") {
  return `<a href="${h(url)}" class="${h(className)}" data-partner-dialog aria-haspopup="dialog" aria-controls="partner-dialog">${h(t(v,caption))}</a>`;
}

export function partnerDialog(v: FormView) {
  const close = h(t(v,["关闭", "Close"]));
  return `<dialog id="partner-dialog" class="partner-dialog" aria-labelledby="partner-dialog-title"
    data-loading="${h(t(v,["正在加载…", "Loading…"]))}" data-saving="${h(t(v,["正在保存…", "Saving…"]))}"
    data-failed="${h(t(v,["操作未完成。请检查资料或刷新页面后重试。", "The action could not be completed. Check the details or reload and try again."]))}"
    data-uncertain="${h(t(v,["未收到保存确认。请刷新页面核对结果后再提交。", "No save confirmation received. Reload and check the result before resubmitting."]))}">
    <header><h2 id="partner-dialog-title"></h2><button type="button" data-dialog-close aria-label="${close}">${close}</button></header>
    <p role="alert" tabindex="-1" class="notice" hidden></p><div data-dialog-content></div>
    </dialog><script>${script}</script>`;
}
