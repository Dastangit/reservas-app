import api from '../api.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { formatDate, formatExperiencePrice } from '../utils/formatters.js';

// Aviso fijo en el panel del dueno (anfitrion u organizador): anuncios ocultos
// por un 10 % vencido, o deudas pendientes con su plazo. Nada si esta al dia.
export const commissionNoticeSlot = () => '<div id="commission-notice"></div>';

export const openTotalsText = (totals = {}) => Object.entries(totals)
  .map(([cur, n]) => formatExperiencePrice(n, cur)).join(' + ');

export async function loadCommissionNotice() {
  const slot = document.getElementById('commission-notice');
  if (!slot) return null;
  try {
    const res = await api.get('/commissions/my');
    const data = res.data || {};
    const t = (key) => i18n.t(key);
    const total = openTotalsText(data.open_totals);
    if (data.suspended_at) {
      slot.innerHTML = `<div class="commission-notice is-suspended" role="alert">
        <strong>${t('commissions.noticeSuspendedTitle')}</strong>
        <p>${t('commissions.noticeSuspendedBody')} ${escapeHtml(total)}.</p>
        <a href="/commissions" data-link>${t('commissions.noticeLink')}</a>
      </div>`;
    } else if (total) {
      slot.innerHTML = `<div class="commission-notice">
        <strong>${t('commissions.noticeOpenTitle')} ${escapeHtml(total)}</strong>
        <p>${t(new Date(data.next_due_at) < new Date() ? 'commissions.noticeOverdueBody' : 'commissions.noticeOpenBody')} ${escapeHtml(formatDate(data.next_due_at))}.</p>
        <a href="/commissions" data-link>${t('commissions.noticeLink')}</a>
      </div>`;
    } else {
      slot.innerHTML = '';
    }
    return data;
  } catch {
    slot.innerHTML = '';
    return null;
  }
}
