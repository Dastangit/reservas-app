import api from '../api.js';
import { escapeHtml } from '../utils/escape.js';
import { formatDate, formatDateTime } from '../utils/formatters.js';
import {
  evidenceHtml, evidenceOf, initEvidence, reviewErrorText, reviewHtml, reviewUrl, rt, summaryHtml,
} from '../utils/reviews.js';

// «Reseñas» de cualquier cuenta: por escribir, recibidas (con su respuesta) y escritas.
const statusBadge = (status) => `<span class="status-badge">${escapeHtml(rt(`status.${status}`))}</span>`;
const hint = (text) => `<p class="field-hint">${escapeHtml(text)}</p>`;

const toWriteHtml = (b) => `
  <div class="booking-card review-card">
    <h3>${escapeHtml(b.subject === 'guest' ? rt('aboutGuest', { title: b.title || '' }) : b.title || '')}</h3>
    ${hint(rt('toWriteUntil', { date: formatDate(b.deadline) }))}
    <a href="${reviewUrl(b.service, b.booking_id)}" data-link class="btn btn-primary btn-sm">${escapeHtml(rt('title'))}</a>
  </div>`;

const replyFormHtml = (r) => `
  <details class="case-fold"${r.status === 'owner_reply' ? ' open' : ''}>
    <summary>${escapeHtml(rt('replyTitle'))}</summary>
    ${hint(rt('replyHint'))}
    <form data-kind="reply" data-id="${escapeHtml(r._id)}">
      <label for="reply-${escapeHtml(r._id)}">${escapeHtml(rt('replyLabel'))}</label>
      <textarea id="reply-${escapeHtml(r._id)}" class="case-text" name="text" rows="4" maxlength="2000" required></textarea>
      ${r.status === 'owner_reply' ? evidenceHtml(`reply-files-${escapeHtml(r._id)}`) : ''}
      <button type="submit" class="btn btn-primary btn-sm">${escapeHtml(rt('replySend'))}</button>
    </form>
  </details>`;

const receivedHtml = (r) => {
  const approved = r.reply?.status === 'approved';
  return `
    <div class="booking-card review-card">
      ${r.status === 'visible' ? '' : statusBadge(r.status)}
      ${reviewHtml({ ...r, listing_title: r.title, reply: approved ? r.reply : null })}
      ${r.reply_by ? hint(rt('replyUntil', { date: formatDateTime(r.reply_by) })) : ''}
      ${r.reply?.status === 'pending' ? hint(rt('replyPending')) : ''}
      ${r.reply?.status === 'rejected' ? hint(rt('replyRejected', { rule: rt(`rules.${r.reply.rule}`) })) : ''}
      ${r.can_reply ? replyFormHtml(r) : ''}
    </div>`;
};

const writtenHtml = (r) => `
  <div class="booking-card review-card">
    ${statusBadge(r.status)}
    ${reviewHtml({ ...r, listing_title: r.title })}
    ${r.rule ? `<p class="booking-deadline">${escapeHtml(rt('ruleApplied', { rule: rt(`rules.${r.rule}`) }))}</p>` : ''}
    ${r.note ? `<p class="case-note">${escapeHtml(r.note)}</p>` : ''}
    ${r.status === 'changes_requested' ? `
      <form data-kind="correct" data-id="${escapeHtml(r._id)}">
        <label for="correct-${escapeHtml(r._id)}">${escapeHtml(rt('correctLabel'))}</label>
        <textarea id="correct-${escapeHtml(r._id)}" class="case-text" name="text" rows="4" maxlength="2000">${escapeHtml(r.text)}</textarea>
        <button type="submit" class="btn btn-primary btn-sm">${escapeHtml(rt('correctSend'))}</button>
      </form>` : ''}
  </div>`;

const section = (title, items, render, empty, before = '') => `
  <section class="reviews-section">
    <h2>${escapeHtml(rt(title))}</h2>
    ${before}
    ${items.length ? items.map(render).join('') : `<p class="no-results">${escapeHtml(rt(empty))}</p>`}
  </section>`;

const ReviewsPage = {
  async render() {
    return `
      <div class="dashboard-page"><div class="container">
        <h1>${escapeHtml(rt('mineTitle'))}</h1>
        <p id="reviews-msg" class="form-message" role="status" hidden></p>
        <div id="my-reviews"></div>
      </div></div>`;
  },

  async init() {
    const root = document.getElementById('my-reviews');
    initEvidence(root);
    root.addEventListener('submit', (event) => {
      event.preventDefault();
      this.send(event.target);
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

  async send(form) {
    const { kind, id } = form.dataset;
    const text = form.elements.text.value;
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      if (kind === 'reply') await api.post(`/reviews/${id}/reply`, { text, evidence: evidenceOf(form) });
      else await api.put(`/reviews/${id}`, { text });
      await this.load();
      this.message(rt(kind === 'reply' ? 'replySent' : 'correctSent'));
    } catch (error) {
      button.disabled = false;
      this.message(reviewErrorText(error), true);
    }
  },

  async load() {
    const root = document.getElementById('my-reviews');
    if (!root) return;
    try {
      const data = (await api.get('/reviews/mine')).data;
      root.innerHTML = section('toWrite', data.to_write, toWriteHtml, 'noneToWrite')
        + section('received', data.received, receivedHtml, 'noneReceived', data.guest?.count ? summaryHtml(data.guest) : '')
        + section('written', data.written, writtenHtml, 'noneWritten');
    } catch {
      root.innerHTML = `<p class="error">${escapeHtml(rt('loadError'))}</p>`;
    }
  },
};

export default ReviewsPage;
