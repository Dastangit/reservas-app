import api from '../api.js';
import i18n from '../i18n.js';
import router from '../router.js';
import { escapeHtml } from '../utils/escape.js';
import { formatDate } from '../utils/formatters.js';
import {
  ASPECTS, LOW_SCORE, REASONS, evidenceHtml, evidenceOf, initEvidence, reviewErrorText, rt,
} from '../utils/reviews.js';
import { showAlert } from '../utils/dialog.js';

const starsHtml = (key) => `
  <fieldset class="rating-row">
    <legend>${escapeHtml(rt(`aspects.${key}`))}</legend>
    <div class="rating-input">
      ${[1, 2, 3, 4, 5].map((n) => `
        <label class="star"><input type="radio" name="${key}" value="${n}" required aria-label="${escapeHtml(rt('starsOf', { n }))}"><span aria-hidden="true">&#9733;</span></label>`).join('')}
    </div>
  </fieldset>`;

const ReviewFormPage = {
  async render() {
    const params = new URLSearchParams(window.location.search);
    this.service = params.get('service') === 'event' ? 'event' : 'stay';
    this.bookingId = params.get('booking_id') || '';
    this.data = null;
    let message = '';
    try {
      this.data = (await api.get(`/reviews/form?service=${this.service}&booking_id=${encodeURIComponent(this.bookingId)}`)).data;
      if (!this.data.can_review) message = rt(this.data.already_written ? 'error.review_exists' : 'error.review_closed');
    } catch (error) {
      message = error.code || error.status === 400 ? rt('notFound') : error.message;
    }
    if (message) {
      return `
        <div class="review-form-page"><div class="container">
          <h1>${escapeHtml(rt('title'))}</h1>
          <p>${escapeHtml(message)}</p>
          <a href="/reviews" data-link class="btn btn-primary">${escapeHtml(rt('mineTitle'))}</a>
        </div></div>`;
    }

    const { subject, title, deadline } = this.data;
    const guest = subject === 'guest';
    return `
      <div class="review-form-page">
        <div class="container">
          <h1>${escapeHtml(rt('title'))}</h1>
          <form id="review-form">
            <h2>${escapeHtml(guest ? rt('aboutGuest', { title: title || '' }) : title || '')}</h2>
            <p class="field-hint">${escapeHtml(rt('blindHint', { date: formatDate(deadline) }))}${guest ? ` ${escapeHtml(rt('privateGuest'))}` : ''}</p>
            ${ASPECTS[subject].map(starsHtml).join('')}
            <fieldset id="review-reasons" class="review-reason-list" hidden>
              <legend>${escapeHtml(rt('reasonsTitle'))}</legend>
              <p class="field-hint">${escapeHtml(rt('lowHint'))}</p>
              ${REASONS[subject].map((r) => `<label><input type="checkbox" name="reasons" value="${r}"> ${escapeHtml(rt(`reasons.${r}`))}</label>`).join('')}
            </fieldset>
            <label for="review-text" id="review-text-label">${escapeHtml(rt('yourReview'))}</label>
            <textarea id="review-text" class="case-text" name="text" rows="5" maxlength="2000" placeholder="${escapeHtml(rt('placeholder'))}"></textarea>
            <div id="review-evidence" hidden>${evidenceHtml('review-files')}</div>
            <p id="review-msg" class="form-message error" role="alert" hidden></p>
            <button type="submit" class="btn btn-primary">${escapeHtml(rt('submit'))}</button>
          </form>
        </div>
      </div>`;
  },

  init() {
    const form = document.getElementById('review-form');
    if (!form) return;
    initEvidence(form);
    form.addEventListener('change', () => this.refresh(form));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.submit(form);
    });
  },

  aspects(form) {
    return Object.fromEntries(ASPECTS[this.data.subject].map((key) => [key, Number(form.elements[key].value)]));
  },

  isLow(form) {
    return Object.values(this.aspects(form)).some((n) => n > 0 && n <= LOW_SCORE);
  },

  // Pinta las estrellas y, con una nota baja, pide motivo, texto y pruebas.
  refresh(form) {
    form.querySelectorAll('.rating-input').forEach((row) => {
      const value = Number(row.querySelector('input:checked')?.value || 0);
      row.querySelectorAll('.star').forEach((star, i) => star.classList.toggle('active', i < value));
    });
    const low = this.isLow(form);
    document.getElementById('review-reasons').hidden = !low;
    document.getElementById('review-evidence').hidden = !low;
    document.getElementById('review-text').required = low;
    document.getElementById('review-text-label').textContent = rt(low ? 'yourReviewLow' : 'yourReview');
  },

  async submit(form) {
    const msg = document.getElementById('review-msg');
    const show = (text) => { msg.textContent = text; msg.hidden = false; };
    const low = this.isLow(form);
    const reasons = low ? [...form.querySelectorAll('[name="reasons"]:checked')].map((el) => el.value) : [];
    if (low && !reasons.length) {
      show(rt('error.review_reason'));
      form.querySelector('[name="reasons"]').focus();
      return;
    }
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      await api.post('/reviews', {
        service: this.service,
        booking_id: this.bookingId,
        aspects: this.aspects(form),
        reasons,
        text: form.elements.text.value,
        evidence: low ? evidenceOf(form) : [],
      });
      await showAlert(i18n.t('review.submitSuccess'));
      router.navigate('/reviews');
    } catch (error) {
      button.disabled = false;
      show(reviewErrorText(error));
    }
  },
};

export default ReviewFormPage;
