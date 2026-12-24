import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { formatDate, formatExperiencePrice } from '../utils/formatters.js';

const t = (key) => i18n.t(key);

// Total por moneda de una lista de deudas, sin conversiones ("12 EUR + 300 CUP").
const totalsText = (list) => {
  const totals = {};
  list.forEach((c) => { totals[c.currency] = Math.round(((totals[c.currency] || 0) + c.amount) * 100) / 100; });
  return Object.entries(totals).map(([cur, n]) => formatExperiencePrice(n, cur)).join(' + ');
};

const statusLabel = (c) => {
  if (c.status === 'open') return c.overdue ? t('commissions.statusOverdue') : t('commissions.statusOpen');
  return t(`commissions.status_${c.status}`);
};

const debtRow = (c) => `
  <li class="commission-debt commission-status-${c.overdue ? 'overdue' : escapeHtml(c.status)}">
    <label class="commission-debt-main">
      ${c.status === 'open' ? `<input type="checkbox" class="debt-check" value="${escapeHtml(c._id)}" data-owner="${escapeHtml(c.owner_id?._id)}">` : ''}
      <span>
        <strong>${escapeHtml(formatExperiencePrice(c.amount, c.currency))}</strong>
        · ${escapeHtml(c.listing_title || t(`commissions.${c.service_type}`))}
        <small>(${t('commissions.basePrefix')} ${escapeHtml(formatExperiencePrice(c.base_amount, c.currency))})</small>
      </span>
    </label>
    <span class="badge-status">${escapeHtml(statusLabel(c))}</span>
    <small class="commission-debt-meta">
      ${c.status === 'open' ? `${t('commissions.dueOn')} ${escapeHtml(formatDate(c.due_at))}` : ''}
      ${c.status === 'paid' ? `${t('commissions.paidOn')} ${escapeHtml(formatDate(c.paid_at))} · ${escapeHtml(c.paid_method || '')}${c.paid_reference ? ` · ${escapeHtml(c.paid_reference)}` : ''}` : ''}
      ${c.status === 'waived' ? escapeHtml(c.waived_reason || '') : ''}
      ${(c.adjustments || []).map((a) => `<br>${t('commissions.adjusted')} ${escapeHtml(formatExperiencePrice(a.from, c.currency))} → ${escapeHtml(formatExperiencePrice(a.to, c.currency))}: ${escapeHtml(a.note)}`).join('')}
    </small>
    ${c.status === 'open' ? `
      <details class="commission-debt-tools">
        <summary>${t('commissions.moreActions')}</summary>
        <form class="commission-inline-form" data-adjust="${escapeHtml(c._id)}">
          <input type="number" name="amount" step="0.01" min="0.01" required placeholder="${t('commissions.newAmount')}" aria-label="${t('commissions.newAmount')}">
          <input type="text" name="note" required maxlength="500" placeholder="${t('commissions.adjustNote')}" aria-label="${t('commissions.adjustNote')}">
          <button type="submit" class="btn btn-outline btn-sm">${t('commissions.adjustBtn')}</button>
        </form>
        <form class="commission-inline-form" data-waive="${escapeHtml(c._id)}">
          <input type="text" name="reason" required maxlength="500" placeholder="${t('commissions.waiveReason')}" aria-label="${t('commissions.waiveReason')}">
          <button type="submit" class="btn btn-outline btn-sm">${t('commissions.waiveBtn')}</button>
        </form>
      </details>` : ''}
  </li>`;

const ownerCard = (owner, debts) => {
  const open = debts.filter((c) => c.status === 'open');
  const hasWhatsApp = Boolean(owner.whatsapp_phone || (owner.phone_whatsapp && owner.phone));
  return `
    <section class="commission-item${owner.debt_suspended_at ? ' commission-status-overdue' : ''}">
      <div class="commission-header">
        <span class="commission-host">${escapeHtml(owner.name || t('commissions.unknownOwner'))}</span>
        <span class="commission-period">${escapeHtml(t(`commissions.role_${owner.role}`))} · ${escapeHtml(owner.email || '')}</span>
        ${owner.debt_suspended_at ? `<span class="badge-status">${t('commissions.suspendedBadge')}</span>` : ''}
      </div>
      ${open.length ? `<p class="commission-body"><strong>${t('commissions.openTotal')}</strong> ${escapeHtml(totalsText(open))}</p>` : ''}
      <ul class="commission-debts">${debts.map(debtRow).join('')}</ul>
      ${open.length ? `
        <form class="commission-pay-form" data-pay-owner="${escapeHtml(owner._id)}">
          <p class="commission-pay-hint">${t('commissions.payHint')}</p>
          <input type="text" name="method" required maxlength="60" placeholder="${t('commissions.method')}" aria-label="${t('commissions.method')}">
          <input type="text" name="reference" maxlength="200" placeholder="${t('commissions.reference')}" aria-label="${t('commissions.reference')}">
          <button type="submit" class="btn btn-success btn-sm">${t('commissions.registerPayment')}</button>
          ${hasWhatsApp
    ? `<button type="button" class="btn btn-outline btn-sm" data-action="commissionWhatsApp" data-arg="${escapeHtml(owner._id)}">${t('commissions.whatsappBtn')}</button>`
    : `<small>${t('commissions.noWhatsapp')}</small>`}
        </form>` : ''}
    </section>`;
};

const AdminCommissionsPage = {
  status: 'overdue',

  async render() {
    if (!auth.isLoggedIn() || !auth.isAdmin()) {
      return `<div class="container"><p>${t('admin.accessDenied')}</p></div>`;
    }
    const tab = (status, label) => `<button class="tab-btn${status === this.status ? ' active' : ''}" data-tab="${status}">${label}</button>`;
    return `
      <div class="admin-commissions-page">
        <div class="container">
          <h1>${t('commissions.adminTitle')}</h1>
          <p class="page-subtitle">${t('commissions.adminSubtitle')}</p>
          <div class="dashboard-tabs">
            ${tab('overdue', t('commissions.tabOverdue'))}
            ${tab('open', t('commissions.tabOpen'))}
            ${tab('paid', t('commissions.tabPaid'))}
            ${tab('waived', t('commissions.tabWaived'))}
          </div>
          <p id="commissions-msg" class="form-message" role="status" hidden></p>
          <div id="commissions-list"><p class="loading">${t('common.loading')}</p></div>
        </div>
      </div>`;
  },

  async init() {
    if (!auth.isLoggedIn() || !auth.isAdmin()) return;

    document.querySelectorAll('.admin-commissions-page .tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.admin-commissions-page .tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.status = btn.dataset.tab;
        this.load();
      });
    });

    window.commissionWhatsApp = async function () {
      try {
        const res = await api.get(`/admin/commissions/owner/${this.dataset.arg}/whatsapp-link`);
        if (res.data?.url) window.open(res.data.url, '_blank', 'noopener');
      } catch (error) {
        AdminCommissionsPage.message(error.message, true);
      }
    };

    const list = document.getElementById('commissions-list');
    list.addEventListener('submit', (event) => {
      const form = event.target;
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      if (form.dataset.payOwner) {
        const ids = [...list.querySelectorAll(`.debt-check[data-owner="${form.dataset.payOwner}"]:checked`)].map((i) => i.value);
        if (ids.length === 0) return this.message(t('commissions.selectDebts'), true);
        return this.act('/admin/commissions/pay', { ids, ...data }, t('commissions.paymentRegistered'));
      }
      if (form.dataset.adjust) return this.act(`/admin/commissions/${form.dataset.adjust}/adjust`, data, t('commissions.adjustedOk'));
      if (form.dataset.waive) return this.act(`/admin/commissions/${form.dataset.waive}/waive`, data, t('commissions.waivedOk'));
      return undefined;
    });

    await this.load();
  },

  message(text, isError = false) {
    const el = document.getElementById('commissions-msg');
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    el.classList.toggle('error', isError);
  },

  async act(url, body, okText) {
    try {
      const res = await api.post(url, body);
      this.message(res.data?.reopened ? `${okText} ${t('commissions.reopened')}` : okText);
      await this.load();
    } catch (error) {
      this.message(error.message, true);
    }
  },

  async load() {
    const list = document.getElementById('commissions-list');
    if (!list) return;
    list.innerHTML = `<p class="loading">${t('common.loading')}</p>`;
    try {
      const res = await api.get(`/admin/commissions?status=${encodeURIComponent(this.status)}`);
      const commissions = res.data?.commissions || [];
      if (commissions.length === 0) {
        list.innerHTML = `<p class="no-results">${t('commissions.empty')}</p>`;
        return;
      }
      // Agrupadas por dueno: un pago puede saldar varias deudas suyas.
      const byOwner = new Map();
      commissions.forEach((c) => {
        const id = c.owner_id?._id || 'unknown';
        if (!byOwner.has(id)) byOwner.set(id, { owner: c.owner_id || {}, debts: [] });
        byOwner.get(id).debts.push(c);
      });
      list.innerHTML = [...byOwner.values()].map(({ owner, debts }) => ownerCard(owner, debts)).join('');
    } catch (error) {
      list.innerHTML = `<p class="error">${t('commissions.loadError')}</p>`;
    }
  },
};

export default AdminCommissionsPage;
