import i18n from '../i18n.js';

// Ventanas de aviso, confirmacion y texto con el estilo de la web, en lugar de
// alert(), confirm() y prompt() del navegador. Hay que esperarlas (await):
//   showAlert(texto)   -> cuando se cierra
//   askConfirm(texto)  -> true / false
//   askText(texto)     -> el texto, o null si se cancela
function open(message, { cancel = true, input = false } = {}) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'app-dialog';
    dialog.innerHTML = `
      <form method="dialog">
        <p class="app-dialog-text" id="app-dialog-text"></p>
        ${input ? '<textarea class="case-text" rows="3" aria-labelledby="app-dialog-text"></textarea>' : ''}
        <div class="app-dialog-actions">
          ${cancel ? `<button type="button" class="btn btn-outline">${i18n.t('common.cancel')}</button>` : ''}
          <button type="submit" class="btn btn-primary">${i18n.t('common.accept')}</button>
        </div>
      </form>`;
    dialog.setAttribute('aria-labelledby', 'app-dialog-text');
    dialog.querySelector('.app-dialog-text').textContent = message;
    const field = dialog.querySelector('textarea');
    let accepted = false;
    dialog.querySelector('form').addEventListener('submit', () => { accepted = true; });
    dialog.querySelector('.btn-outline')?.addEventListener('click', () => dialog.close());
    // Tambien se cierra con Escape, que cuenta como cancelar.
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (input) resolve(accepted ? field.value : null);
      else resolve(accepted);
    });
    document.body.appendChild(dialog);
    dialog.showModal();
    (field || dialog.querySelector('[type="submit"]')).focus();
  });
}

export const showAlert = (message) => open(message, { cancel: false });
export const askConfirm = (message) => open(message);
export const askText = (message) => open(message, { input: true });
