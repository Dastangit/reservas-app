import api from '../api.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { formatDateTime } from '../utils/formatters.js';
import { bookingErrorText, hasOpenCase } from '../utils/bookingRequest.js';
import { showAlert, askConfirm } from '../utils/dialog.js';

// «No vino» / «no se presento» y cancelacion del dueno, igual para alojamientos
// y eventos. Lo que cada parte puede hacer llega en `booking.actions`; las
// reglas viven en backend/utils/noShow.js.
const API = { stay: '/bookings', event: '/experience-bookings' };
const t = (key, vars = {}) => Object.entries(vars)
  .reduce((text, [name, value]) => text.replace(`{${name}}`, () => value), i18n.t(`noShow.${key}`));

const noteHtml = (label, note) => (note
  ? `<p class="case-note"><strong>${escapeHtml(t(label))}:</strong> ${escapeHtml(note)}</p>` : '');

const button = (action, cls, label) => `<button type="button" class="btn ${cls} btn-sm" data-action="caseAction" data-arg="${action}">${escapeHtml(label)}</button>`;

const textarea = (id, label) => `
  <label for="${id}">${escapeHtml(label)}</label>
  <textarea id="${id}" class="case-text" rows="3" maxlength="1000"></textarea>`;

const fold = (summary, hint, body) => `
  <details class="case-fold">
    <summary>${escapeHtml(summary)}</summary>
    <p class="field-hint">${escapeHtml(hint)}</p>
    ${body}
  </details>`;

// Como esta el caso, dicho a quien lo lee.
const stateHtml = (c, side) => {
  const other = side === 'client' ? 'owner' : 'client';
  const mine = c.claimed_by === side;
  if (c.state === 'open') {
    const key = mine ? `waiting_${side}` : `asked_${side}`;
    return `<p><strong>${escapeHtml(t(key, { date: formatDateTime(c.respond_by) }))}</strong></p>
      ${noteHtml(mine ? 'yourNote' : `note_${other}`, c.note)}`;
  }
  if (c.state === 'disputed') return `<p><strong>${escapeHtml(t('disputed'))}</strong></p>`;
  let key = 'served';
  if (c.outcome === `${side}_absent`) key = `absent_${side}`;
  else if (c.outcome === `${other}_absent`) key = `otherAbsent_${side}`;
  return `<p><strong>${escapeHtml(t(key))}</strong></p>`;
};

// `late`: cancelar ahora cuesta media marca al dueno.
export const caseHtml = (service, booking, side, { late = false } = {}) => {
  const c = booking.no_show;
  const can = booking.actions || {};
  const id = escapeHtml(booking._id);
  const parts = [];
  if (c?.state) parts.push(stateHtml(c, side));
  if (can.respond) {
    parts.push(`${textarea(`case-respond-${id}`, t('respondLabel'))}
      <div class="booking-card-actions">
        ${button('deny', 'btn-primary', t(`deny_${side}`))}
        ${button('agree', 'btn-outline', t(`agree_${side}`))}
      </div>`);
  }
  if (can.appeal) {
    parts.push(fold(t('appeal'), t('appealHint', { date: formatDateTime(c.appeal_until) }),
      textarea(`case-appeal-${id}`, t('appealLabel')) + button('appeal', 'btn-primary', t('appealSend'))));
  }
  if (can.report) {
    parts.push(fold(t(`report_${side}`), t(`reportHint_${side}`),
      textarea(`case-report-${id}`, t('reportLabel')) + button('report', 'btn-danger', t('reportSend'))));
  }
  if (can.owner_cancel) {
    parts.push(fold(t('ownerCancel'), t(late ? 'ownerCancelLate' : 'ownerCancelHint'),
      textarea(`case-cancel-${id}`, t('ownerCancelLabel')) + button('cancel', 'btn-danger', t('ownerCancelSend'))));
  }
  if (!parts.length) return '';
  const tone = hasOpenCase(booking) ? ' is-open' : '';
  return `<div class="case-box${tone}" data-service="${service}" data-side="${side}" data-id="${id}"${late ? ' data-late' : ''}>${parts.join('')}</div>`;
};

// Quien cancelo y por que, para la otra parte.
export const cancelledByOwnerHtml = (booking, side) => {
  if (booking.status !== 'cancelled' || !['host', 'organizer'].includes(booking.cancelled_by)) return '';
  return `<p class="field-hint">${escapeHtml(t(side === 'client' ? 'cancelledByOwner' : 'cancelledByYou'))}</p>
    ${noteHtml('reason', booking.cancellation_reason)}`;
};

const REQUESTS = {
  report: (note) => ['/no-show', { note }],
  agree: (note) => ['/no-show/respond', { agree: true, note }],
  deny: (note) => ['/no-show/respond', { agree: false, note }],
  appeal: (note) => ['/no-show/appeal', { note }],
  cancel: (note) => ['/owner-cancel', { reason: note }],
};
const DONE = { report: 'reported', agree: 'agreed', deny: 'sentToAdmin', appeal: 'sentToAdmin', cancel: 'ownerCancelled' };

const confirmText = (kind, side, late) => {
  if (kind === 'cancel') return t(late ? 'ownerCancelLateConfirm' : 'ownerCancelConfirm');
  if (kind === 'agree') return t(`agreeConfirm_${side}`);
  if (kind === 'report') return t(`reportConfirm_${side}`);
  return '';
};

// `reload` vuelve a pintar la lista, tambien si fallo: el caso pudo cambiar.
export function initCaseActions(reload) {
  window.caseAction = async function (kind) {
    const box = this.closest('.case-box');
    if (!box || !REQUESTS[kind]) return;
    const { service, side, id } = box.dataset;
    const field = (this.closest('details') || box).querySelector('.case-text');
    const note = field?.value.trim() || '';
    // Sin explicacion, el admin no tendria con que decidir.
    if (['deny', 'appeal'].includes(kind) && !note) {
      await showAlert(t('noteRequired'));
      field?.focus();
      return;
    }
    const question = confirmText(kind, side, 'late' in box.dataset);
    if (question && !await askConfirm(question)) return;
    box.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const [path, body] = REQUESTS[kind](note);
      await api.post(`${API[service]}/${id}${path}`, body);
      await showAlert(t(DONE[kind]));
    } catch (error) {
      await showAlert(i18n.t('common.errorPrefix') + bookingErrorText(error));
    }
    await reload();
  };
}
