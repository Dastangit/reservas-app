import api from '../api.js';
import i18n from '../i18n.js';
import { chatErrorText } from '../utils/chat.js';
import { escapeHtml } from '../utils/escape.js';

// «Reportar al administrador», en el chat y en cada reserva. Es privado: la otra
// parte no se entera.
const REASONS = ['off_platform', 'advance_payment', 'offensive', 'scam', 'other'];

export const reportHtml = ({ chat, service, booking }) => {
  const t = (key) => i18n.t(`report.${key}`);
  const id = escapeHtml(chat || booking);
  const target = chat ? `data-chat="${id}"` : `data-booking="${id}" data-service="${service}"`;
  return `
    <details class="case-fold report-box" ${target}>
      <summary>${t('title')}</summary>
      <p class="field-hint">${t('hint')}</p>
      <label for="report-reason-${id}">${t('reasonLabel')}</label>
      <select id="report-reason-${id}" class="case-text report-reason">
        ${REASONS.map((r) => `<option value="${r}">${t(`reasons.${r}`)}</option>`).join('')}
      </select>
      <label for="report-text-${id}">${t('messageLabel')}</label>
      <textarea id="report-text-${id}" class="case-text report-text" rows="3" maxlength="2000"></textarea>
      <button type="button" class="btn btn-danger btn-sm" data-action="sendReport">${t('send')}</button>
      <p class="report-result" role="status"></p>
    </details>`;
};

window.sendReport = async function () {
  const box = this.closest('.report-box');
  const result = box.querySelector('.report-result');
  const reason = box.querySelector('.report-reason').value;
  const message = box.querySelector('.report-text').value.trim();
  if (reason === 'other' && !message) {
    result.textContent = i18n.t('report.messageRequired');
    box.querySelector('.report-text').focus();
    return;
  }
  const { chat, booking, service } = box.dataset;
  this.disabled = true;
  try {
    await api.post('/feedback/report', { reason, message, ...(chat ? { chat_id: chat } : { booking_id: booking, service }) });
    box.querySelector('.report-text').value = '';
    result.textContent = i18n.t('report.sent');
  } catch (error) {
    result.textContent = chatErrorText(error);
  }
  this.disabled = false;
};
