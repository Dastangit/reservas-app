import api from '../api.js';
import i18n from '../i18n.js';
import { escapeHtml } from './escape.js';
import { formatDate } from './formatters.js';

// Piezas comunes de las resenas. Mismas listas que backend/utils/reviewRules.js.
export const ASPECTS = {
  stay: ['cleanliness', 'accuracy', 'communication', 'location'],
  event: ['organization', 'as_announced', 'treatment'],
  guest: ['punctuality', 'treatment', 'rules'],
};
export const REASONS = {
  stay: ['dirty', 'not_as_described', 'missing_services', 'arrival_problems', 'unresponsive', 'overcharged',
    'advance_payment', 'bad_treatment', 'noise', 'other'],
  event: ['changed_without_notice', 'not_as_announced', 'bad_organization', 'overcharged', 'advance_payment',
    'unsafe_place', 'bad_treatment', 'other'],
  guest: ['broke_rules', 'damages', 'bad_treatment', 'very_late', 'extra_people', 'underpaid', 'other'],
};
export const RULES = ['insults', 'personal_data', 'advertising', 'off_topic', 'pressure', 'fake', 'no_show', 'illegal'];
export const LOW_SCORE = 2;
const MAX_EVIDENCE = 3;

export const rt = (key, vars = {}) => Object.entries(vars)
  .reduce((text, [name, value]) => text.replace(`{${name}}`, () => value), i18n.t(`review.${key}`));

export const reviewErrorText = (error) => {
  const key = `review.error.${error?.code}`;
  const text = error?.code ? i18n.t(key) : key;
  return text === key ? error?.message || '' : text;
};

export const reviewUrl = (service, bookingId) => `/review/new?service=${service}&booking_id=${encodeURIComponent(bookingId)}`;

// Boton «Escribir reseña» de una reserva (booking.actions.review lo decide el backend).
export const reviewButton = (service, booking) => (booking.actions?.review
  ? `<a href="${reviewUrl(service, booking._id)}" data-link class="btn btn-primary btn-sm">${escapeHtml(i18n.t('booking.writeReview'))}</a>` : '');

const num = (n) => Number(n).toLocaleString(i18n.currentLang, { maximumFractionDigits: 1 });
export const scoreHtml = (n) => `<span class="review-score"><span aria-hidden="true">&#9733;</span> ${escapeHtml(num(n))}</span>`;

export const aspectsHtml = (aspects) => {
  const entries = Object.entries(aspects || {});
  if (!entries.length) return '';
  return `<dl class="review-aspects">${entries.map(([key, value]) => `
    <div><dt>${escapeHtml(rt(`aspects.${key}`))}</dt><dd>${escapeHtml(num(value))}</dd></div>`).join('')}</dl>`;
};

export const reasonsHtml = (reasons) => (reasons?.length
  ? `<ul class="review-reasons">${reasons.map((r) => `<li>${escapeHtml(rt(`reasons.${r}`))}</li>`).join('')}</ul>` : '');

export const replyHtml = (reply) => (reply?.text ? `
  <div class="review-reply"><strong>${escapeHtml(rt('replyOf'))}</strong><p class="review-text">${escapeHtml(reply.text)}</p></div>` : '');

// Resena tal como se lee: nota, aspectos, motivos, texto y respuesta.
export const reviewHtml = (r) => `
  <article class="review-item">
    <header class="review-head">
      ${scoreHtml(r.rating)}
      <span>${escapeHtml([r.author, r.listing_title].filter(Boolean).join(' · '))}</span>
      <small>${escapeHtml(formatDate(r.submitted_at))}</small>
    </header>
    ${aspectsHtml(r.aspects)}
    ${reasonsHtml(r.reasons)}
    ${r.text ? `<p class="review-text">${escapeHtml(r.text)}</p>` : ''}
    ${replyHtml(r.reply)}
  </article>`;

export const summaryHtml = ({ count, score, aspects }) => {
  if (!count) return `<p>${escapeHtml(i18n.t('property.noReviews'))}</p>`;
  if (score === null) return `<p><strong>${escapeHtml(rt('new'))}</strong> · ${escapeHtml(rt('count', { n: count }))}. ${escapeHtml(rt('newHint'))}</p>`;
  return `<p>${scoreHtml(score)} · ${escapeHtml(rt('count', { n: count }))}</p>${aspectsHtml(aspects)}`;
};

const howHtml = () => `
  <details class="case-fold">
    <summary>${escapeHtml(rt('howTitle'))}</summary>
    <ul>${['howVerified', 'howModerated', 'howScore'].map((key) => `<li>${escapeHtml(rt(key))}</li>`).join('')}</ul>
    <a href="/terms#reviews" data-link>${escapeHtml(rt('howRules'))}</a>
  </details>`;

// Bloque de la ficha: se rellena despues de pintar la pagina.
export async function loadReviews(slot, endpoint) {
  if (!slot) return;
  try {
    const { summary, reviews } = (await api.get(endpoint)).data;
    slot.innerHTML = summaryHtml(summary) + reviews.map(reviewHtml).join('') + howHtml();
  } catch {
    slot.innerHTML = `<p class="error">${escapeHtml(rt('loadError'))}</p>`;
  }
}

// Lo que otros duenos dijeron del cliente, en la solicitud que espera respuesta.
export const guestReviewsHtml = (data) => (data?.reviews?.length ? `
  <details class="case-fold">
    <summary>${escapeHtml(`${rt('guestTitle')} (${data.summary.count})`)}</summary>
    ${summaryHtml(data.summary)}
    ${data.reviews.map(reviewHtml).join('')}
  </details>` : '');

// ===== Pruebas privadas (fotos o capturas) =====

export const evidenceHtml = (id) => `
  <div class="review-evidence" data-images="[]">
    <label for="${id}">${escapeHtml(rt('evidence'))}</label>
    <p class="field-hint">${escapeHtml(rt('evidenceHint'))}</p>
    <input type="file" id="${id}" accept="image/jpeg,image/png,image/webp" multiple>
    <ul class="review-evidence-list"></ul>
    <p class="field-hint" role="status"></p>
  </div>`;

export const evidenceOf = (container) => JSON.parse(container.querySelector('.review-evidence')?.dataset.images || '[]');

// Reduce la foto antes de subirla: ahorra datos y quita la ubicacion del EXIF.
async function shrink(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.8); });
    return blob ? new File([blob], 'evidence.jpg', { type: 'image/jpeg' }) : file;
  } catch {
    return file;
  }
}

function paintEvidence(box) {
  const images = JSON.parse(box.dataset.images);
  box.querySelector('ul').innerHTML = images.map((_, i) => `
    <li>${escapeHtml(rt('evidenceItem', { n: i + 1 }))}
      <button type="button" class="btn btn-outline btn-sm" data-action="removeEvidence" data-arg="${i}">${escapeHtml(rt('evidenceRemove'))}</button></li>`).join('');
}

window.removeEvidence = function (index) {
  const box = this.closest('.review-evidence');
  box.dataset.images = JSON.stringify(JSON.parse(box.dataset.images).filter((_, i) => i !== Number(index)));
  paintEvidence(box);
};

// Las imagenes se suben al elegirlas; mientras tanto no se puede enviar.
export function initEvidence(root) {
  root.addEventListener('change', async (event) => {
    const input = event.target.closest('.review-evidence input[type="file"]');
    if (!input) return;
    const box = input.closest('.review-evidence');
    const status = box.querySelector('[role="status"]');
    const submit = input.form?.querySelector('[type="submit"]');
    const files = [...input.files];
    input.value = '';
    if (submit) submit.disabled = true;
    input.disabled = true;
    status.textContent = rt('uploading');
    let message = '';
    for (const file of files) {
      const images = JSON.parse(box.dataset.images);
      if (images.length >= MAX_EVIDENCE) { message = rt('error.review_evidence'); break; }
      try {
        const res = await api.uploadFile('/reviews/evidence', await shrink(file));
        box.dataset.images = JSON.stringify([...images, res.data]);
        paintEvidence(box);
      } catch (error) {
        message = reviewErrorText(error);
        break;
      }
    }
    status.textContent = message;
    input.disabled = false;
    if (submit) submit.disabled = false;
  });
}
