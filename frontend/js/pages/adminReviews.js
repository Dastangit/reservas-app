import api from '../api.js';
import { escapeHtml, safeUrl } from '../utils/escape.js';
import { formatDateTime } from '../utils/formatters.js';
import { RULES, reviewErrorText, reviewHtml, rt } from '../utils/reviews.js';

const t = (key, vars) => rt(`admin.${key}`, vars);
const TABS = ['pending', 'waiting', 'published', 'rejected'];

const evidenceLinks = (links) => (links?.length ? `
  <p><strong>${escapeHtml(t('evidence'))}:</strong> ${links.map((url, i) => `
    <a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(rt('evidenceItem', { n: i + 1 }))}</a>`).join(' · ')}</p>` : '');

// Que se puede decidir segun el estado (reglas en backend/controllers/reviewController.js).
const actionsFor = (r) => {
  const replyPending = r.reply?.status === 'pending';
  if (r.status === 'moderation') {
    return [['publish', replyPending ? 'publishWithReply' : 'publish', 'btn-success'], ['changes', 'changes', 'btn-outline'],
      ...(replyPending ? [['reject_reply', 'reject_reply', 'btn-outline']] : []), ['reject', 'reject', 'btn-danger']];
  }
  if (r.status === 'visible') {
    return [...(replyPending ? [['publish_reply', 'publish_reply', 'btn-success'], ['reject_reply', 'reject_reply', 'btn-outline']] : []),
      ['reject', 'withdraw', 'btn-danger']];
  }
  return r.status === 'rejected' ? [['publish', 'publish', 'btn-success']] : [];
};

const decisionHtml = (r) => {
  const actions = actionsFor(r);
  if (!actions.length) return '';
  const id = escapeHtml(r._id);
  const needsRule = r.status !== 'rejected';
  return `
    <form class="case-decision" data-id="${id}">
      ${needsRule ? `
        <label for="rule-${id}">${escapeHtml(t('rule'))}</label>
        <select id="rule-${id}" name="rule" class="case-text">
          <option value="">${escapeHtml(t('ruleNone'))}</option>
          ${RULES.map((rule) => `<option value="${rule}">${escapeHtml(rt(`rules.${rule}`))}</option>`).join('')}
        </select>
        <label for="note-${id}">${escapeHtml(t('note'))}</label>
        <textarea id="note-${id}" name="note" class="case-text" rows="2" maxlength="1000"></textarea>` : ''}
      <div class="booking-card-actions">
        ${actions.map(([action, label, cls]) => `<button type="submit" name="action" value="${action}" class="btn ${cls} btn-sm">${escapeHtml(t(label))}</button>`).join('')}
      </div>
    </form>`;
};

const cardHtml = (r) => `
  <div class="booking-card review-card">
    <p><strong>${escapeHtml(t('from', { author: r.author || '—', recipient: r.recipient || '—' }))}</strong>
      <span class="status-badge">${escapeHtml(rt(`status.${r.status}`))}</span></p>
    ${reviewHtml({ ...r, author: '', listing_title: r.title, reply: null })}
    ${evidenceLinks(r.evidence)}
    ${r.status === 'submitted' && r.blind_until ? `<p class="field-hint">${escapeHtml(t('blindUntil', { date: formatDateTime(r.blind_until) }))}</p>` : ''}
    ${r.status === 'owner_reply' ? `<p class="field-hint">${escapeHtml(t('replyUntil', { date: formatDateTime(r.reply_by) }))}</p>` : ''}
    ${r.reply ? `
      <div class="review-reply">
        <strong>${escapeHtml(r.reply.status === 'pending' ? t('replyStatus') : rt('replyOf'))}</strong>
        <p class="review-text">${escapeHtml(r.reply.text)}</p>
        ${r.reply.rule && r.reply.status === 'rejected' ? `<p class="field-hint">${escapeHtml(rt('ruleApplied', { rule: rt(`rules.${r.reply.rule}`) }))}</p>` : ''}
        ${evidenceLinks(r.reply.evidence)}
      </div>` : ''}
    ${r.moderation?.rule ? `<p class="booking-deadline">${escapeHtml(rt('ruleApplied', { rule: rt(`rules.${r.moderation.rule}`) }))}</p>` : ''}
    ${r.moderation?.note ? `<p class="case-note">${escapeHtml(r.moderation.note)}</p>` : ''}
    ${decisionHtml(r)}
  </div>`;

const AdminReviewsPage = {
  state: 'pending',
  page: 1,

  async render() {
    return `
      <div class="admin-reviews-page"><div class="container">
        <h1>${escapeHtml(t('title'))}</h1>
        <p class="page-subtitle">${escapeHtml(t('subtitle'))}</p>
        <div class="dashboard-tabs">${TABS.map((tab) => `
          <button class="tab-btn${tab === this.state ? ' active' : ''}" data-tab="${tab}">${escapeHtml(t(`tab_${tab}`))}</button>`).join('')}</div>
        <p id="reviews-msg" class="form-message" role="status" hidden></p>
        <div id="admin-reviews-list"></div>
      </div></div>`;
  },

  async init() {
    this.page = 1;
    const tabs = document.querySelectorAll('.admin-reviews-page .tab-btn');
    tabs.forEach((btn) => btn.addEventListener('click', () => {
      tabs.forEach((b) => b.classList.toggle('active', b === btn));
      this.state = btn.dataset.tab;
      this.page = 1;
      this.load();
    }));
    const list = document.getElementById('admin-reviews-list');
    list.addEventListener('submit', (event) => {
      event.preventDefault();
      this.decide(event.target, event.submitter?.value);
    });
    list.addEventListener('click', (event) => {
      const button = event.target.closest('[data-page]');
      if (!button) return;
      this.page = Number(button.dataset.page);
      this.load();
    });
    await this.load();
  },

  message(text, isError = false) {
    const el = document.getElementById('reviews-msg');
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    el.classList.toggle('error', isError);
    el.scrollIntoView({ block: 'center' });
  },

  async decide(form, action) {
    if (!action) return;
    const rule = form.elements.rule?.value || undefined;
    const needsRule = ['reject', 'changes', 'reject_reply'].includes(action);
    if (needsRule && !rule) {
      this.message(rt('error.review_rule'), true);
      form.elements.rule.focus();
      return;
    }
    const buttons = form.querySelectorAll('button');
    buttons.forEach((b) => { b.disabled = true; });
    try {
      await api.post(`/admin/reviews/${form.dataset.id}/moderate`, {
        action, rule: needsRule ? rule : undefined, note: form.elements.note?.value.trim() || undefined,
      });
      await this.load();
      this.message(t('done'));
    } catch (error) {
      buttons.forEach((b) => { b.disabled = false; });
      this.message(reviewErrorText(error), true);
    }
  },

  async load() {
    const list = document.getElementById('admin-reviews-list');
    if (!list) return;
    const { state, page } = this;
    try {
      const { reviews, total_count: total, per_page: perPage } = (await api.get(`/admin/reviews?state=${state}&page=${page}`)).data;
      if (state !== this.state || page !== this.page) return;
      const pager = [
        page > 1 ? `<button type="button" class="btn btn-outline btn-sm" data-page="${page - 1}">${escapeHtml(t('prev'))}</button>` : '',
        page * perPage < total ? `<button type="button" class="btn btn-outline btn-sm" data-page="${page + 1}">${escapeHtml(t('next'))}</button>` : '',
      ].join('');
      list.innerHTML = (reviews.map(cardHtml).join('') || `<p class="no-results">${escapeHtml(t('empty'))}</p>`)
        + (pager ? `<div class="booking-card-actions">${pager}</div>` : '');
    } catch {
      list.innerHTML = `<p class="error">${escapeHtml(rt('loadError'))}</p>`;
    }
  },
};

export default AdminReviewsPage;
