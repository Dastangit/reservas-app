import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { formatDate, formatDateTime, formatExperienceDate, formatExperienceTime } from '../utils/formatters.js';
import { bookingErrorText } from '../utils/bookingRequest.js';
import { askConfirm } from '../utils/dialog.js';

const t = (key) => i18n.t(`cases.${key}`);
const num = (n) => (Number(n) || 0).toLocaleString(i18n.currentLang);

const whenText = (c) => {
  if (c.service === 'stay') return `${formatDate(c.start)} – ${formatDate(c.end)}`;
  return c.start ? `${formatExperienceDate(c.start, c.timezone)} ${formatExperienceTime(c.start, c.timezone)}` : '';
};

const personHtml = (role, person) => `
  <div>
    <h4>${escapeHtml(t(role))}</h4>
    <p>${escapeHtml(person?.name || t('deleted'))}</p>
    ${person ? `
      <p class="case-contact">${escapeHtml([person.email, person.phone].filter(Boolean).join(' · '))}</p>
      <p>${escapeHtml(i18n.t('bookingRequest.marks'))}: ${num(person.marks)}</p>` : ''}
  </div>`;

// Una version del caso: quien, cuando y que dijo.
const versionHtml = (who, what, at, note) => `
  <li>
    <strong>${escapeHtml(t(who))}</strong> · ${escapeHtml(t(what))}
    <small>${escapeHtml(formatDateTime(at))}</small>
    <p class="case-note">${escapeHtml(note || t('noNote'))}</p>
  </li>`;

const caseCard = (c) => {
  const n = c.no_show;
  const claimer = n.claimed_by;
  const other = claimer === 'client' ? 'owner' : 'client';
  return `
    <article class="booking-card">
      <div class="booking-card-header">
        <h3>${escapeHtml(c.title || t('untitled'))}</h3>
        <span class="status-badge">${escapeHtml(t(c.service))}</span>
      </div>
      <div class="booking-card-body">
        <p>${escapeHtml(whenText(c))}</p>
        <div class="case-people">${personHtml('client', c.client)}${personHtml('owner', c.owner)}</div>
        <ul class="case-versions">
          ${versionHtml(claimer, `says_${claimer}`, n.claimed_at, n.note)}
          ${n.responded_at ? versionHtml(other, 'denies', n.responded_at, n.response_note) : ''}
          ${n.appealed_at ? versionHtml(other, 'appeals', n.appealed_at, n.appeal_note) : ''}
        </ul>
        ${n.state === 'open' ? `<p class="booking-deadline">${escapeHtml(t('waitingUntil').replace('{date}', formatDateTime(n.respond_by)))}</p>` : `
          <form class="case-decision" data-service="${escapeHtml(c.service)}" data-id="${escapeHtml(c._id)}">
            <fieldset>
              <legend>${escapeHtml(t('decision'))}</legend>
              ${['client_absent', 'owner_absent', 'served'].map((o) => `
                <label><input type="radio" name="outcome" value="${o}" required> ${escapeHtml(t(`outcome_${o}`))}</label>`).join('')}
            </fieldset>
            <label for="case-note-${escapeHtml(c._id)}">${escapeHtml(t('noteLabel'))}</label>
            <textarea id="case-note-${escapeHtml(c._id)}" class="case-text" name="note" rows="2" minlength="3" maxlength="1000" required></textarea>
            <button type="submit" class="btn btn-primary btn-sm">${escapeHtml(t('decide'))}</button>
          </form>`}
      </div>
    </article>`;
};

const AdminCasesPage = {
  state: 'disputed',

  async render() {
    if (!auth.isLoggedIn() || !auth.isAdmin()) {
      return `<div class="container"><p>${i18n.t('admin.accessDenied')}</p></div>`;
    }
    const tab = (state) => `<button class="tab-btn${state === this.state ? ' active' : ''}" data-tab="${state}">${escapeHtml(t(`tab_${state}`))}</button>`;
    return `
      <div class="admin-cases-page">
        <div class="container">
          <h1>${escapeHtml(t('title'))}</h1>
          <p class="page-subtitle">${escapeHtml(t('subtitle'))}</p>
          <div class="dashboard-tabs">${tab('disputed')}${tab('open')}</div>
          <p id="cases-msg" class="form-message" role="status" hidden></p>
          <div id="cases-list"><p class="loading">${i18n.t('common.loading')}</p></div>
        </div>
      </div>`;
  },

  async init() {
    if (!auth.isLoggedIn() || !auth.isAdmin()) return;
    document.querySelectorAll('.admin-cases-page .tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.admin-cases-page .tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.state = btn.dataset.tab;
        this.load();
      });
    });
    document.getElementById('cases-list').addEventListener('submit', (event) => {
      event.preventDefault();
      this.decide(event.target);
    });
    await this.load();
  },

  message(text, isError = false) {
    const el = document.getElementById('cases-msg');
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    el.classList.toggle('error', isError);
  },

  async decide(form) {
    const { outcome, note } = Object.fromEntries(new FormData(form));
    if (!await askConfirm(`${t(`outcome_${outcome}`)}. ${t('decideConfirm')}`)) return;
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      await api.post(`/admin/cases/${form.dataset.service}/${form.dataset.id}/resolve`, { outcome, note });
      this.message(t('decided'));
      await this.load();
    } catch (error) {
      submit.disabled = false;
      this.message(bookingErrorText(error), true);
    }
  },

  async load() {
    const list = document.getElementById('cases-list');
    if (!list) return;
    const { state } = this;
    list.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;
    try {
      const res = await api.get(`/admin/cases?state=${state}`);
      if (state !== this.state) return;
      const cases = res.data?.cases || [];
      list.innerHTML = cases.length
        ? cases.map(caseCard).join('')
        : `<p class="no-results">${escapeHtml(t(`empty_${state}`))}</p>`;
    } catch {
      list.innerHTML = `<p class="error">${escapeHtml(t('loadError'))}</p>`;
    }
  },
};

export default AdminCasesPage;
