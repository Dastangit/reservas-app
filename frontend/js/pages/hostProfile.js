import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { emailFormHtml, initEmailForm } from '../components/EmailForm.js';
import { bookingErrorText } from '../utils/bookingRequest.js';
import { escapeHtml } from '../utils/escape.js';
import {
  fetchProfile, needsContact, contactRequiredNotice, contactFieldsHtml, initContactFields, readContactFields,
} from '../utils/contactPhone.js';

const HostProfilePage = {
  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn() || !auth.isHost()) {
      return `<div class="container"><p>${t('host.accessDenied')}</p></div>`;
    }

    // La sesion guardada no trae el telefono: se lee del servidor.
    const user = { ...auth.getUser(), ...(await fetchProfile()) };
    const needsPhone = !user.phone;

    return `
      <div class="profile-page">
        <div class="container">
          <h1>${t('profile.hostTitle')}</h1>

          ${needsContact(user) ? contactRequiredNotice(user) : ''}

          <div class="profile-card">
            <form id="profile-form">
              <div class="form-group">
                <label>${t('profile.name')}</label>
                <input type="text" id="name" value="${escapeHtml(user?.name || '')}" required>
              </div>

              ${contactFieldsHtml({
                phone: user?.phone || '',
                phoneWhatsapp: user.phone_whatsapp || needsPhone,
                whatsappPhone: user?.whatsapp_phone || '',
                autofocus: needsPhone,
              })}

              <div id="error-message" class="error-message" style="display:none;"></div>
              <div id="success-message" class="success-message" style="display:none;"></div>

              <button type="submit" class="btn btn-primary">${t('profile.saveChanges')}</button>
            </form>
          </div>
          ${emailFormHtml(user?.email)}
        </div>
      </div>
    `;
  },

  init() {
    const form = document.getElementById('profile-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        await this.handleSave();
      });
    }
    initContactFields(() => 'host');
    initEmailForm();
  },

  async handleSave() {
    const name = document.getElementById('name')?.value;
    const errorEl = document.getElementById('error-message');
    const successEl = document.getElementById('success-message');

    const contact = readContactFields();
    if (contact.error) {
      errorEl.textContent = contact.error;
      errorEl.style.display = 'block';
      successEl.style.display = 'none';
      document.getElementById(contact.field)?.focus();
      return;
    }

    try {
      const response = await api.put('/users/profile', { name, ...contact.data });

      if (response.success) {
        successEl.textContent = i18n.t('profile.updateSuccess');
        successEl.style.display = 'block';
        errorEl.style.display = 'none';
        document.querySelector('.phone-required-notice')?.remove();

        const user = auth.getUser();
        auth.setAuth(auth.getToken(), auth.getRefreshToken(), { ...user, name, phone: contact.data.phone, whatsapp_phone: contact.data.whatsapp_phone });
      }
    } catch (error) {
      errorEl.textContent = bookingErrorText(error) || i18n.t('profile.updateFailed');
      errorEl.style.display = 'block';
    }
  }
};

export default HostProfilePage;
