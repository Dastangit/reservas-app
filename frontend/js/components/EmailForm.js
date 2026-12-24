import api from '../api.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { bookingErrorText } from '../utils/bookingRequest.js';

// Perfil: poner o corregir el correo propio (opcional; se entra tambien con el
// telefono). Pide la contrasena porque con el correo se entra en la cuenta.
const t = (key) => i18n.t(`emailForm.${key}`);

export const emailFormHtml = (email = '') => `
  <div class="profile-card">
    <form id="email-form">
      <div class="form-group">
        <label for="account-email">${escapeHtml(t('label'))}</label>
        <input type="email" id="account-email" value="${escapeHtml(email)}" required autocomplete="email">
        <small class="field-hint">${escapeHtml(t('hint'))}</small>
      </div>
      <div class="form-group">
        <label for="email-password">${escapeHtml(t('password'))}</label>
        <input type="password" id="email-password" required autocomplete="current-password">
      </div>
      <p id="email-form-msg" class="form-message" role="status" hidden></p>
      <button type="submit" class="btn btn-outline">${escapeHtml(t('save'))}</button>
    </form>
  </div>`;

export function initEmailForm(onSaved = () => {}) {
  const form = document.getElementById('email-form');
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = document.getElementById('email-form-msg');
    const password = document.getElementById('email-password');
    const submit = form.querySelector('button');
    submit.disabled = true;
    try {
      const { data } = await api.put('/users/email', {
        email: document.getElementById('account-email').value,
        current_password: password.value,
        lang: i18n.currentLang,
      });
      message.textContent = t(data.email_unverified ? 'savedConfirm' : 'saved');
      message.classList.remove('error');
      password.value = '';
      onSaved();
    } catch (error) {
      message.textContent = bookingErrorText(error);
      message.classList.add('error');
    }
    message.hidden = false;
    submit.disabled = false;
  });
}
