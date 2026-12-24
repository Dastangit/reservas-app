import api from '../api.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { formatDate, formatDateTime } from '../utils/formatters.js';

// Admin → Usuarios → Reputacion: marcas, historial de faltas y botones (quitar
// limite, reabrir anuncios, quitar una falta), siempre con una nota.
const t = (key, vars = {}) => Object.entries(vars)
  .reduce((text, [name, value]) => text.replace(`{${name}}`, () => value), i18n.t(`reputation.${key}`));
const num = (n) => (Number(n) || 0).toLocaleString(i18n.currentLang);
const PER_PAGE = 20;

const noteForm = (action, id, label) => `
  <form class="commission-inline-form" data-do="${action}" data-id="${escapeHtml(id)}">
    <input type="text" name="note" required minlength="3" maxlength="1000" placeholder="${escapeHtml(t('note'))}" aria-label="${escapeHtml(t('note'))}">
    <button type="submit" class="btn btn-outline btn-sm">${escapeHtml(label)}</button>
  </form>`;

const userCard = (u) => {
  const isTourist = u.role === 'tourist';
  const facts = [
    `${i18n.t('bookingRequest.marks')}: ${u.marks_expire_at
      ? i18n.t('account.marksUntil').replace('{marks}', num(u.marks)).replace('{date}', formatDate(u.marks_expire_at))
      : num(u.marks)}`,
  ];
  if (isTourist) facts.push(`${i18n.t('bookingRequest.completedServices')}: ${num(u.completed_services)}`);
  else {
    const r = u.response;
    facts.push(`${i18n.t('account.responseRate')}: ${r.rate === null ? i18n.t('account.noRequestsYet') : `${num(r.rate)} %`}`);
  }
  return `
    <section class="commission-item">
      <div class="commission-header">
        <span class="commission-host">${escapeHtml(u.name)}</span>
        <span class="commission-period">${escapeHtml(i18n.t(`commissions.role_${u.role}`))} · ${escapeHtml(u.email || u.phone || '')}</span>
        ${isTourist ? `<span class="status-badge standing-${escapeHtml(u.level)}">${escapeHtml(i18n.t(`bookingRequest.level.${u.level}`))}</span>` : ''}
        ${isTourist && u.limits_lifted ? `<span class="status-badge">${escapeHtml(t('limitLifted'))}</span>` : ''}
        ${u.marks_suspended_at ? `<span class="status-badge rejected">${escapeHtml(i18n.t('account.hiddenMarks'))}</span>` : ''}
        ${u.debt_suspended_at ? `<span class="status-badge rejected">${escapeHtml(i18n.t('commissions.hiddenBadge'))}</span>` : ''}
      </div>
      <p>${escapeHtml(facts.join(' · '))}</p>
      ${isTourist && u.level === 'limited' ? noteForm('lift', u._id, t('liftBtn')) : ''}
      ${u.marks_suspended_at ? noteForm('reopen', u._id, t('reopenBtn')) : ''}
      <details class="commission-debt-tools" data-faults="${escapeHtml(u._id)}">
        <summary>${escapeHtml(t('history'))}</summary>
        <div class="fault-list"></div>
      </details>
    </section>`;
};

const faultRow = (f) => `
  <li>
    <strong>${escapeHtml(t(`kind_${f.kind}`))}</strong> · ${escapeHtml(t('amount', { n: num(f.amount) }))}
    <small>${escapeHtml([f.listing_title, formatDateTime(f.at)].filter(Boolean).join(' · '))}</small>
    ${f.revoked_at
    ? `<p class="case-note">${escapeHtml(t('removed', { date: formatDate(f.revoked_at) }))}${f.revoke_note ? ` ${escapeHtml(f.revoke_note)}` : ''}</p>`
    : noteForm('remove', f._id, t('removeBtn'))}
  </li>`;

const URLS = {
  lift: (id) => `/admin/reputations/${id}/lift-limit`,
  reopen: (id) => `/admin/reputations/${id}/reopen`,
  remove: (id) => `/admin/faults/${id}/remove`,
};
const DONE = { lift: 'lifted', reopen: 'reopened', remove: 'faultRemoved' };

const AdminReputations = {
  render: () => `
    <p class="page-subtitle">${escapeHtml(t('subtitle'))}</p>
    <form id="reputation-filters" class="commission-inline-form" role="search">
      <select name="role" aria-label="${escapeHtml(t('role'))}">
        <option value="">${escapeHtml(t('allRoles'))}</option>
        ${['tourist', 'host', 'organizer'].map((r) => `<option value="${r}">${escapeHtml(i18n.t(`commissions.role_${r}`))}</option>`).join('')}
      </select>
      <input type="search" name="q" maxlength="100" placeholder="${escapeHtml(t('search'))}" aria-label="${escapeHtml(t('search'))}">
      <label class="reputation-check"><input type="checkbox" name="with_marks" value="1" checked> ${escapeHtml(t('withMarks'))}</label>
      <button type="submit" class="btn btn-primary btn-sm">${escapeHtml(t('filter'))}</button>
    </form>
    <p id="reputation-msg" class="form-message" role="status" hidden></p>
    <div id="reputation-list"></div>
    <div id="reputation-pages" class="pagination-controls"></div>`,

  async init() {
    this.page = 1;
    document.getElementById('reputation-filters').addEventListener('submit', (event) => {
      event.preventDefault();
      this.load(1);
    });
    const list = document.getElementById('reputation-list');
    list.addEventListener('submit', (event) => {
      event.preventDefault();
      this.act(event.target);
    });
    // `toggle` no burbujea: se escucha en la captura.
    list.addEventListener('toggle', (event) => {
      if (event.target.open && event.target.dataset.faults) this.loadFaults(event.target);
    }, true);
    window.reputationPage = (page) => this.load(Number(page));
    await this.load(1);
  },

  message(text, isError = false) {
    const el = document.getElementById('reputation-msg');
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    el.classList.toggle('error', isError);
  },

  async act(form) {
    const { do: action, id } = form.dataset;
    if (!URLS[action]) return;
    const submit = form.querySelector('button');
    submit.disabled = true;
    try {
      const res = await api.post(URLS[action](id), { note: new FormData(form).get('note') });
      this.message(t(res.data?.still_hidden ? 'reopenedStillDebt' : DONE[action]));
      await this.load(this.page);
    } catch (error) {
      submit.disabled = false;
      this.message(error.message, true);
    }
  },

  async loadFaults(details) {
    const box = details.querySelector('.fault-list');
    box.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;
    try {
      const res = await api.get(`/admin/reputations/${details.dataset.faults}/faults`);
      const faults = res.data?.faults || [];
      box.innerHTML = faults.length
        ? `<ul class="case-versions">${faults.map(faultRow).join('')}</ul>` : `<p>${escapeHtml(t('noFaults'))}</p>`;
    } catch {
      box.innerHTML = `<p class="error">${escapeHtml(t('loadError'))}</p>`;
    }
  },

  async load(page) {
    const list = document.getElementById('reputation-list');
    const pages = document.getElementById('reputation-pages');
    if (!list) return;
    const params = new URLSearchParams({ page, limit: PER_PAGE });
    new FormData(document.getElementById('reputation-filters')).forEach((value, key) => value && params.set(key, value));
    list.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;
    pages.innerHTML = '';
    try {
      const { users, total_count: total, per_page: perPage } = (await api.get(`/admin/reputations?${params}`)).data;
      this.page = page;
      if (!users.length) {
        list.innerHTML = `<p class="no-results">${escapeHtml(t('empty'))}</p>`;
        return;
      }
      list.innerHTML = users.map(userCard).join('');
      const last = Math.ceil(total / perPage);
      if (last > 1) {
        pages.innerHTML = `
          <button type="button" class="btn btn-outline btn-sm" ${page <= 1 ? 'disabled' : ''} data-action="reputationPage" data-arg="${page - 1}">← ${i18n.t('auditLog.prev')}</button>
          <span>${i18n.t('auditLog.pageOf').replace('{page}', page).replace('{pages}', last).replace('{total}', total)}</span>
          <button type="button" class="btn btn-outline btn-sm" ${page >= last ? 'disabled' : ''} data-action="reputationPage" data-arg="${page + 1}">${i18n.t('auditLog.next')} →</button>`;
      }
    } catch {
      list.innerHTML = `<p class="error">${escapeHtml(t('loadError'))}</p>`;
    }
  },
};

export default AdminReputations;
