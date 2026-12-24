import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { accountPanelSlot, loadAccountPanel } from '../components/AccountPanel.js';
import { emailFormHtml, initEmailForm } from '../components/EmailForm.js';
import { bookingErrorText } from '../utils/bookingRequest.js';
import { escapeHtml } from '../utils/escape.js';
import {
  fetchProfile, needsContact, contactRequiredNotice, contactFieldsHtml, initContactFields, readContactFields,
} from '../utils/contactPhone.js';

const ProfilePage = {
  async render() {
    const t = (key) => i18n.t(key);
    if (!auth.isLoggedIn()) {
      return `<div class="container"><p>${t('profile.loginPromptBefore')} <a href="/login" data-link>${t('common.login')}</a> ${t('profile.loginPromptAfter')}</p></div>`;
    }

    // La sesion guardada no trae el telefono: se lee del servidor.
    const user = { ...auth.getUser(), ...(await fetchProfile()) };
    const needsPhone = !user.phone && user.role !== 'admin';
    this.role = user.role;

    return `
      <div class="profile-page">
        <div class="container">
          <h1>${t('profile.title')}</h1>

          ${needsContact(user) ? contactRequiredNotice(user) : ''}
          ${user.role === 'tourist' ? accountPanelSlot() : ''}

          <div class="profile-card">
            <form id="profile-form">
              <div class="form-group">
                <label for="name">${t('profile.name')}</label>
                <input type="text" id="name" value="${escapeHtml(user?.name || '')}" required>
              </div>

              ${contactFieldsHtml({
                phone: user?.phone || '',
                phoneWhatsapp: user.phone_whatsapp || needsPhone,
                whatsappPhone: user?.whatsapp_phone || '',
                required: user.role !== 'admin',
                autofocus: needsPhone,
                label: t('profile.phone'),
              })}

              <div class="form-group">
                <label for="profile-role">${t('profile.role')}</label>
                <input type="text" id="profile-role" value="${escapeHtml(user?.role ? t(`drawer.role.${user.role}`) : '')}" disabled>
              </div>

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
    initContactFields(() => this.role);
    initEmailForm(() => { if (document.getElementById('account-panel')) loadAccountPanel(); });
    if (document.getElementById('account-panel')) loadAccountPanel();
  },

  async handleSave() {
    const name = document.getElementById('name')?.value;
    const errorEl = document.getElementById('error-message');
    const successEl = document.getElementById('success-message');

    const contact = readContactFields({ phoneOptional: auth.getRole() === 'admin' });
    if (contact.error) {
      errorEl.textContent = contact.error;
      errorEl.style.display = 'block';
      successEl.style.display = 'none';
      document.getElementById(contact.field)?.focus();
      return;
    }
    const { phone } = contact.data;

    try {
      const response = await api.put('/users/profile', { name, ...contact.data });

      if (response.success) {
        successEl.textContent = i18n.t('profile.updateSuccess');
        successEl.style.display = 'block';
        errorEl.style.display = 'none';
        document.querySelector('.phone-required-notice')?.remove();

        const user = auth.getUser();
        auth.setAuth(auth.getToken(), auth.getRefreshToken(), { ...user, name, phone });
      }
    } catch (error) {
      errorEl.textContent = bookingErrorText(error) || i18n.t('profile.updateFailed');
      errorEl.style.display = 'block';
    }
  }
};

export default ProfilePage;
