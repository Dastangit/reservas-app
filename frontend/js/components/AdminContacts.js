import api from '../api.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { bookingErrorText } from '../utils/bookingRequest.js';

// Admin → Usuarios → Contacto: corregir el correo o el telefono de cualquier
// cuenta. La persona conserva su cuenta y su contrasena.
const t = (key) => i18n.t(`contactFix.${key}`);
const PER_PAGE = 20;

const field = (u, { name, type, label, required = false }) => `
  <div class="form-group">
    <label for="${name}-${u._id}">${escapeHtml(label)}</label>
    <input type="${type}" id="${name}-${u._id}" name="${name}" value="${escapeHtml(u[name] || '')}" ${required ? 'required' : ''} autocomplete="off">
  </div>`;

const userCard = (u) => `
  <section class="commission-item">
    <div class="commission-header">
      <span class="commission-host">${escapeHtml(u.name)}</span>
      <span class="commission-period">${escapeHtml(i18n.t(`commissions.role_${u.role}`))} · ${escapeHtml([u.email, u.phone].filter(Boolean).join(' · '))}</span>
    </div>
    <details class="commission-debt-tools">
      <summary>${escapeHtml(t('edit'))}</summary>
      <form class="contact-fix-form" data-id="${escapeHtml(u._id)}">
        ${field(u, { name: 'email', type: 'email', label: t('email') })}
        ${field(u, { name: 'phone', type: 'tel', label: i18n.t('auth.phone'), required: true })}
        <label class="reputation-check"><input type="checkbox" name="phone_whatsapp" ${u.phone_whatsapp ? 'checked' : ''}> ${escapeHtml(i18n.t('auth.phoneWhatsapp'))}</label>
        ${field(u, { name: 'whatsapp_phone', type: 'tel', label: t('otherWhatsapp') })}
        <p class="form-message" role="status" hidden></p>
        <button type="submit" class="btn btn-primary btn-sm">${escapeHtml(t('save'))}</button>
      </form>
    </details>
  </section>`;

const AdminContacts = {
  render: () => `
    <p class="page-subtitle">${escapeHtml(t('subtitle'))}</p>
    <form id="contact-search" class="commission-inline-form" role="search">
      <input type="search" name="q" maxlength="100" placeholder="${escapeHtml(t('search'))}" aria-label="${escapeHtml(t('search'))}">
      <button type="submit" class="btn btn-primary btn-sm">${escapeHtml(i18n.t('reputation.filter'))}</button>
    </form>
    <div id="contact-list"></div>`,

  async init() {
    document.getElementById('contact-search').addEventListener('submit', (event) => {
      event.preventDefault();
      this.load();
    });
    document.getElementById('contact-list').addEventListener('submit', (event) => {
      event.preventDefault();
      this.save(event.target);
    });
    await this.load();
  },

  async save(form) {
    const message = form.querySelector('.form-message');
    const submit = form.querySelector('button');
    const data = new FormData(form);
    submit.disabled = true;
    try {
      await api.put(`/admin/users/${form.dataset.id}/contact`, {
        email: data.get('email'),
        phone: data.get('phone'),
        phone_whatsapp: data.has('phone_whatsapp'),
        whatsapp_phone: data.get('whatsapp_phone'),
        lang: i18n.currentLang,
      });
      message.textContent = t('saved');
      message.classList.remove('error');
    } catch (error) {
      message.textContent = bookingErrorText(error);
      message.classList.add('error');
    }
    message.hidden = false;
    submit.disabled = false;
  },

  // Las cuentas mas recientes primero: quien acaba de registrarse mal sale arriba.
  async load() {
    const list = document.getElementById('contact-list');
    const q = new FormData(document.getElementById('contact-search')).get('q');
    list.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;
    try {
      const res = await api.get(`/users?${new URLSearchParams({ limit: PER_PAGE, q })}`);
      const users = (res.data || []).filter((u) => u.role !== 'admin');
      const more = res.pagination.total > PER_PAGE ? `<p class="field-hint">${escapeHtml(t('more'))}</p>` : '';
      list.innerHTML = users.length ? users.map(userCard).join('') + more : `<p class="no-results">${escapeHtml(t('empty'))}</p>`;
    } catch {
      list.innerHTML = `<p class="error">${escapeHtml(i18n.t('reputation.loadError'))}</p>`;
    }
  },
};

export default AdminContacts;
