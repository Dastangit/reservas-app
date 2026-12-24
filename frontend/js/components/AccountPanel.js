import api from '../api.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { formatDate } from '../utils/formatters.js';
import { openTotalsText } from './CommissionNotice.js';

// Recuadro «Tu cuenta», siempre visible: nivel, limites usados y marcas del
// cliente; tasa de respuesta y 10 % del dueno. Las reglas viven en
// backend/utils/bookingRules.js y ownerReputation.js.
export const accountPanelSlot = () => '<section id="account-panel" class="account-panel" aria-labelledby="account-panel-title" hidden></section>';

const t = (key, vars = {}) => Object.entries(vars)
  .reduce((text, [name, value]) => text.replace(`{${name}}`, value), i18n.t(`account.${key}`));
const num = (n) => (Number(n) || 0).toLocaleString(i18n.currentLang);
const usedOf = (used, limit) => t('usedOf', { used: num(used), limit: num(limit) });

export async function fetchStanding() {
  try {
    return (await api.get('/users/standing')).data || null;
  } catch {
    return null;
  }
}

// Aviso de correo sin confirmar, con el boton para pedir otro enlace. Solo sale
// cuando el backend lo exige (hay proveedor de correo).
// Sin correo en la cuenta se manda a ponerlo en el perfil.
const emailNotice = (missing) => (missing ? `
  <div class="account-panel-email">
    <p>${escapeHtml(t('emailMissing'))}</p>
    <a class="btn btn-secondary btn-sm" href="/profile" data-link>${escapeHtml(t('emailAdd'))}</a>
  </div>` : `
  <div class="account-panel-email">
    <p id="email-notice" role="status">${escapeHtml(t('emailUnverified'))}</p>
    <button type="button" class="btn btn-secondary btn-sm" data-action="resendEmailVerification">${escapeHtml(t('emailResend'))}</button>
  </div>`);

window.resendEmailVerification = async function resendEmailVerification() {
  const notice = document.getElementById('email-notice');
  this.disabled = true;
  try {
    const { data } = await api.post('/auth/verify-email/resend', { lang: i18n.currentLang });
    // sent false: ya se confirmo (p. ej. desde el telefono).
    notice.textContent = t(data.sent ? 'emailSent' : 'emailVerified');
  } catch (error) {
    notice.textContent = t(error.code === 'email_limit' ? 'emailLimit' : 'emailFailed');
    this.disabled = false;
  }
};

const panelHtml = ({ badge, badgeClass, rows, note, rules }) => `
  <div class="account-panel-head">
    <h2 id="account-panel-title">${t('title')}</h2>
    ${badge ? `<span class="status-badge ${badgeClass}">${escapeHtml(badge)}</span>` : ''}
  </div>
  <dl class="account-panel-facts">
    ${rows.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}
  </dl>
  ${note ? `<p class="account-panel-note">${escapeHtml(note)}</p>` : ''}
  <details>
    <summary>${t('rulesTitle')}</summary>
    <ul>${rules.map((key) => `<li>${escapeHtml(t(key))}</li>`).join('')}</ul>
  </details>`;

const touristNote = (s) => {
  if (s.level === 'limited') return t('noteLimited');
  if (s.level === 'reliable') return t('noteReliable');
  return t(s.completed_services > 0 ? 'noteMarks' : 'noteNew');
};

const marksRow = (s) => [t('marks'), s.marks_expire_at
  ? t('marksUntil', { marks: num(s.marks), date: formatDate(s.marks_expire_at) })
  : num(s.marks)];

const touristPanel = (s) => panelHtml({
  badge: i18n.t(`bookingRequest.level.${s.level}`),
  badgeClass: `standing-${escapeHtml(s.level)}`,
  rows: [
    [t('pending'), usedOf(s.used.pending, s.limits.pending)],
    [t('accepted'), usedOf(s.used.accepted, s.limits.accepted)],
    [t('completed'), num(s.completed_services)],
    marksRow(s),
  ],
  note: touristNote(s),
  rules: ['ruleCancel', 'ruleLateCancel', 'ruleNoShow', 'ruleAnswer', 'ruleTwoMarks', 'ruleExpire'],
});

const ownerPanel = (s, commissions) => {
  const rows = [];
  if (s.response) {
    const { rate, answered, expired, pending, window_days: days } = s.response;
    rows.push(
      [t('toAnswer'), num(pending)],
      [t('responseRate'), rate === null
        ? t('noRequestsYet')
        : t('rateDetail', { rate: num(rate), answered: num(answered), total: num(answered + expired), days: num(days) })],
    );
  }
  // Sin datos del 10 % (fallo de red) no se afirma que este al dia.
  if (commissions) {
    const total = openTotalsText(commissions.open_totals);
    rows.push([t('debt'), total ? t('debtDue', { total, date: formatDate(commissions.next_due_at) }) : t('noDebt')]);
  }
  if (s.response) rows.push(marksRow(s));
  const byMarks = Boolean(s.marks_suspended_at);
  const suspended = byMarks || Boolean(commissions?.suspended_at);
  return panelHtml({
    badge: commissions || suspended ? t(suspended ? 'hidden' : 'inOrder') : '',
    badgeClass: suspended ? 'standing-limited' : 'standing-reliable',
    rows,
    note: byMarks ? t('noteOwnerHidden') : '',
    rules: [
      ...(s.response ? ['ruleDeadline', 'ruleExpired'] : []), 'ruleTenPercent', 'ruleHidden',
      'ownerRuleLateCancel', 'ownerRuleNoShow', 'ownerRuleAnswer', 'ownerRuleTwoMarks', 'ruleExpire',
    ],
  });
};

// Para duenos se le pasan los datos de /commissions/my (loadCommissionNotice).
export async function loadAccountPanel(commissionsPromise = null) {
  const [standing, commissions] = await Promise.all([fetchStanding(), commissionsPromise]);
  const slot = document.getElementById('account-panel');
  if (!slot || !standing || standing.role === 'admin') return;
  slot.innerHTML = (standing.role === 'tourist' ? touristPanel(standing) : ownerPanel(standing, commissions))
    + (standing.email_unverified ? emailNotice(standing.email_missing) : '');
  slot.hidden = false;
}

// Aviso corto antes de enviar una solicitud: cuantas lleva y que cuenta como falta.
export async function loadRequestReminder() {
  const standing = await fetchStanding();
  const el = document.getElementById('request-reminder');
  if (!el || standing?.role !== 'tourist') return;
  if (standing.email_unverified) {
    el.textContent = i18n.t('bookingRequest.error.email_unverified');
    return;
  }
  el.textContent = t('requestReminder', { used: num(standing.used.pending), limit: num(standing.limits.pending) });
}

// Aviso corto del registro, segun el papel elegido.
export const registerNoteText = (role) => t(`register.${['host', 'organizer'].includes(role) ? role : 'tourist'}`);
