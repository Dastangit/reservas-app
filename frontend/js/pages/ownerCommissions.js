import auth from '../auth.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { formatDate, formatExperiencePrice } from '../utils/formatters.js';
import { commissionNoticeSlot, loadCommissionNotice } from '../components/CommissionNotice.js';
import { subscribeToPush, syncPushSubscription } from '../utils/push.js';

const t = (key) => i18n.t(key);

const statusText = (c) => {
  if (c.status === 'open') return c.overdue ? t('commissions.statusOverdue') : t('commissions.statusOpen');
  return t(`commissions.status_${c.status}`);
};

const row = (c) => `
  <li class="commission-debt commission-status-${c.overdue ? 'overdue' : escapeHtml(c.status)}">
    <span class="commission-debt-main">
      <strong>${escapeHtml(formatExperiencePrice(c.amount, c.currency))}</strong>
      · ${escapeHtml(c.listing_title || t(`commissions.${c.service_type}`))}
      <small>(${t('commissions.ownerBasePrefix')} ${escapeHtml(formatExperiencePrice(c.base_amount, c.currency))})</small>
    </span>
    <span class="badge-status">${escapeHtml(statusText(c))}</span>
    <small class="commission-debt-meta">
      ${c.status === 'open' ? `${t('commissions.dueOn')} ${escapeHtml(formatDate(c.due_at))}` : ''}
      ${c.status === 'paid' ? `${t('commissions.paidOn')} ${escapeHtml(formatDate(c.paid_at))}` : ''}
    </small>
  </li>`;

// Las deudas del 10 % del dueno. Solo las ve: el pago se acuerda fuera de la
// plataforma y lo registra el admin.
const OwnerCommissionsPage = {
  async render() {
    if (!auth.isLoggedIn() || !['host', 'organizer'].includes(auth.getRole())) {
      return `<div class="container"><p>${t('host.accessDenied')}</p></div>`;
    }
    return `
      <div class="owner-commissions-page">
        <div class="container">
          <h1>${t('commissions.ownerTitle')}</h1>
          <p class="page-subtitle">${t('commissions.ownerSubtitle')}</p>
          ${commissionNoticeSlot()}
          <div id="owner-push"></div>
          <ul class="commission-debts" id="owner-commissions"><li class="loading">${t('common.loading')}</li></ul>
        </div>
      </div>`;
  },

  async init() {
    if (!auth.isLoggedIn() || !['host', 'organizer'].includes(auth.getRole())) return;
    const [data] = await Promise.all([loadCommissionNotice(), this.renderPush()]);
    const list = document.getElementById('owner-commissions');
    if (!list) return;
    if (!data) {
      list.innerHTML = `<li class="error">${t('commissions.loadError')}</li>`;
      return;
    }
    const commissions = data.commissions || [];
    list.innerHTML = commissions.length
      ? commissions.map(row).join('')
      : `<li class="no-results">${t('commissions.ownerEmpty')}</li>`;
  },

  // Ofrece activar los avisos si este dispositivo no esta suscrito.
  async renderPush() {
    const box = document.getElementById('owner-push');
    if (!box) return;
    const { subscribed, reason } = await syncPushSubscription();
    if (subscribed || reason === 'unsupported') return;
    box.innerHTML = `<p class="commission-push">${t('commissions.pushPitch')}
      <button type="button" class="btn btn-outline btn-sm" id="owner-push-btn">${t('commissions.pushBtn')}</button></p>`;
    document.getElementById('owner-push-btn').addEventListener('click', async () => {
      const result = await subscribeToPush();
      box.innerHTML = `<p class="commission-push">${result.ok ? t('commissions.pushOn') : t('commissions.pushFailed')}</p>`;
    });
  },
};

export default OwnerCommissionsPage;
