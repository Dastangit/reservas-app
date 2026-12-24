import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { showAlert } from '../utils/dialog.js';

const t = (key) => i18n.t(key);

const CHANNEL_NAMES = { whatsapp: () => 'WhatsApp', sms: () => 'SMS', email: () => t('passwordResets.email') };

// El SMS se envia desde el movil del admin: enlace para abrirlo alli y texto
// para copiarlo si esta en un ordenador.
const showSms = (userId, sms) => {
  const box = document.getElementById(`reset-sms-${userId}`);
  if (!box) return;
  box.innerHTML = `
    <label for="reset-sms-text-${escapeHtml(userId)}">${escapeHtml(t('passwordResets.smsHelp').replace('{phone}', sms.phone))}</label>
    <textarea id="reset-sms-text-${escapeHtml(userId)}" rows="4" readonly>${escapeHtml(sms.text)}</textarea>
    <a href="${escapeHtml(sms.url)}" class="btn btn-outline btn-sm">${t('passwordResets.smsOpen')}</a>
  `;
  box.hidden = false;
  box.querySelector('textarea').select();
};

const AdminPasswordResetsPage = {
  async render() {
    if (!auth.isLoggedIn() || !auth.isAdmin()) {
      return `<div class="container"><p>${t('admin.accessDenied')}</p></div>`;
    }

    return `
      <div class="admin-password-resets-page">
        <div class="container">
          <h1>${t('passwordResets.title')}</h1>
          <p class="page-subtitle">${t('passwordResets.subtitle')}</p>

          <div id="password-resets-list">
            <p class="loading">${t('common.loading')}</p>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    if (!auth.isLoggedIn() || !auth.isAdmin()) return;

    await this.loadRequests();

    window.deliverPasswordReset = async (userId, method) => {
      try {
        const response = await api.get(`/admin/password-resets/${userId}/delivery-links`);
        if (method === 'sms') {
          if (response.data?.sms) showSms(userId, response.data.sms);
          else await showAlert(t('passwordResets.smsUnavailable'));
          return;
        }
        const url = method === 'whatsapp' ? response.data?.whatsapp_url : response.data?.mailto_url;
        if (url) {
          if (method === 'whatsapp') window.open(url, '_blank', 'noopener');
          else window.location.href = url;
        } else {
          await showAlert(method === 'whatsapp' ? t('passwordResets.noPhone') : t('passwordResets.noEmail'));
        }
      } catch (error) {
        await showAlert(t('common.errorPrefix') + error.message);
      }
    };
  },

  async loadRequests() {
    const list = document.getElementById('password-resets-list');
    if (!list) return;

    try {
      const response = await api.get('/admin/password-resets');
      const requests = response.data?.requests || [];

      if (requests.length === 0) {
        list.innerHTML = `<p class="no-results">${t('passwordResets.empty')}</p>`;
        return;
      }

      list.innerHTML = requests.map((r) => `
        <div class="property-list-item">
          <div class="property-info">
            <h3>${escapeHtml(r.name)} <span class="status-badge">${escapeHtml(i18n.t(`drawer.role.${r.role}`))}</span></h3>
            <p>${escapeHtml([r.email, r.phone].filter(Boolean).join(' · '))}</p>
            ${CHANNEL_NAMES[r.channel] ? `<p>${t('passwordResets.wanted')} <strong>${CHANNEL_NAMES[r.channel]()}</strong></p>` : ''}
            <p style="font-size:var(--fs-xs);color:var(--text-light);">${t('passwordResets.expires')} ${new Date(r.expires_at).toLocaleString(i18n.currentLang)}</p>
          </div>
          <div class="property-actions">
            <button data-action="deliverPasswordReset" data-arg="${escapeHtml(r.user_id)}" data-arg2="whatsapp" class="btn btn-outline btn-sm">WhatsApp</button>
            <button data-action="deliverPasswordReset" data-arg="${escapeHtml(r.user_id)}" data-arg2="mailto" class="btn btn-outline btn-sm">${t('passwordResets.email')}</button>
            ${r.sms_available ? `<button data-action="deliverPasswordReset" data-arg="${escapeHtml(r.user_id)}" data-arg2="sms" class="btn btn-outline btn-sm">SMS</button>` : ''}
          </div>
          <div class="form-group" id="reset-sms-${escapeHtml(r.user_id)}" hidden></div>
        </div>
      `).join('');
    } catch (error) {
      list.innerHTML = `<p class="error">${t('passwordResets.loadError')}</p>`;
    }
  }
};

export default AdminPasswordResetsPage;
