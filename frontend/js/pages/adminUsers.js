import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import AdminReputations from '../components/AdminReputations.js';
import AdminContacts from '../components/AdminContacts.js';
import { statusLabel } from '../utils/statusLabel.js';
import { showAlert, askConfirm, askText } from '../utils/dialog.js';

const AdminUsersPage = {
  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn() || !auth.isAdmin()) {
      return `<div class="container"><p>${t('admin.accessDenied')}</p></div>`;
    }

    // ?view=reputation: marcas y faltas; ?view=contact: corregir correo o telefono.
    const current = new URLSearchParams(window.location.search).get('view');
    const isReputation = current === 'reputation';
    const isContact = current === 'contact';
    const view = (href, label, active) => `<a href="${href}" data-link class="btn btn-sm ${active ? 'btn-primary" aria-current="page' : 'btn-outline'}">${label}</a>`;
    const views = `<nav class="admin-views">
      ${view('/admin/users', t('reputation.viewHosts'), !isReputation && !isContact)}
      ${view('/admin/users?view=reputation', t('reputation.viewReputation'), isReputation)}
      ${view('/admin/users?view=contact', t('contactFix.view'), isContact)}
    </nav>`;
    if (isContact) {
      return `<div class="admin-users-page"><div class="container">
        <h1>${t('contactFix.title')}</h1>${views}${AdminContacts.render()}
      </div></div>`;
    }
    if (isReputation) {
      return `<div class="admin-users-page"><div class="container">
        <h1>${t('reputation.title')}</h1>${views}${AdminReputations.render()}
      </div></div>`;
    }

    return `
      <div class="admin-users-page">
        <div class="container">
          <h1>${t('admin.hostManagementTitle')}</h1>
          ${views}
          <div class="dashboard-tabs">
            <button class="tab-btn active" data-action="filterHosts" data-arg="">${t('statusLabel.tabs.peopleAll')}</button>
            <button class="tab-btn" data-action="filterHosts" data-arg="pending">${t('dashboard.pending')}</button>
            <button class="tab-btn" data-action="filterHosts" data-arg="approved">${t('statusLabel.tabs.peopleApproved')}</button>
            <button class="tab-btn" data-action="filterHosts" data-arg="rejected">${t('statusLabel.tabs.peopleRejected')}</button>
          </div>
          
          <div id="hosts-list">
            <p class="loading">${t('admin.loadingHosts')}</p>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    if (!auth.isLoggedIn() || !auth.isAdmin()) return;
    if (document.getElementById('contact-list')) {
      await AdminContacts.init();
      return;
    }
    if (document.getElementById('reputation-list')) {
      await AdminReputations.init();
      return;
    }

    window.filterHosts = async (status) => {
      document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
      event.target.classList.add('active');
      await this.loadHosts(status);
    };

    window.approveHost = async (id) => {
      try {
        await api.post(`/admin/hosts/${id}/approve`);
        await showAlert(i18n.t('admin.hostApproved'));
        await this.loadHosts('');
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + error.message);
      }
    };

    window.rejectHost = async (id) => {
      const reason = await askText(i18n.t('admin.enterRejectionReason'));
      if (reason !== null) {
        try {
          await api.post(`/admin/hosts/${id}/reject`, { reason });
          await showAlert(i18n.t('admin.hostRejected'));
          await this.loadHosts('');
        } catch (error) {
          await showAlert(i18n.t('common.errorPrefix') + error.message);
        }
      }
    };

    window.suspendHost = async (id) => {
      if (await askConfirm(i18n.t('admin.suspendConfirm'))) {
        try {
          await api.post(`/admin/hosts/${id}/suspend`);
          await showAlert(i18n.t('admin.hostSuspended'));
          await this.loadHosts('');
        } catch (error) {
          await showAlert(i18n.t('common.errorPrefix') + error.message);
        }
      }
    };

    window.reactivateHost = async (id) => {
      try {
        await api.post(`/admin/hosts/${id}/reactivate`);
        await this.loadHosts('');
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + error.message);
      }
    };

    window.deleteHost = async (id) => {
      if (await askConfirm(i18n.t('admin.deleteHostConfirm'))) {
        try {
          await api.delete(`/admin/hosts/${id}`);
          await showAlert(i18n.t('admin.hostDeleted'));
          await this.loadHosts('');
        } catch (error) {
          await showAlert(i18n.t('common.errorPrefix') + error.message);
        }
      }
    };

    await this.loadHosts('');
  },

  async loadHosts(status) {
    const list = document.getElementById('hosts-list');
    list.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;

    try {
      const url = status ? `/admin/hosts?host_status=${status}` : '/admin/hosts';
      const response = await api.get(url);
      const hosts = response.data?.hosts || [];

      if (hosts.length === 0) {
        list.innerHTML = `<p class="no-results">${i18n.t('admin.noHostsFound')}</p>`;
        return;
      }

      list.innerHTML = hosts.map(h => `
        <div class="property-list-item">
          <div class="property-list-item-summary" data-action="toggleHostDetail" data-arg="${h._id}">
            <div class="property-info">
              <h3>${escapeHtml(h.name)}</h3>
              <p>${escapeHtml(h.email || i18n.t('admin.noEmail'))} | ${escapeHtml(h.phone || i18n.t('admin.noPhone'))}</p>
              <div class="badge-row"><span class="status-badge ${escapeHtml(h.host_status)}">${escapeHtml(statusLabel('statusLabel.approval', h.host_status))}</span>
              <span class="status-badge ${escapeHtml(h.status)}">${escapeHtml(statusLabel('statusLabel.account', h.status))}</span></div>
            </div>
            <button type="button" class="btn btn-outline btn-sm property-detail-toggle">${i18n.t('admin.viewDetail')}</button>
          </div>

          <div class="property-detail-panel" id="host-detail-${h._id}" style="display:none;">
            <div class="property-detail-grid">
              <div>
                <h4>${i18n.t('admin.contactHeading')}</h4>
                <p>Email: ${escapeHtml(h.email || i18n.t('admin.noEmail'))}</p>
                <p>${i18n.t('auth.phone')}: ${escapeHtml(h.phone || i18n.t('admin.notRegistered'))}</p>
                <p>WhatsApp: ${escapeHtml(h.whatsapp_phone || (h.phone_whatsapp ? h.phone : i18n.t('admin.notRegistered')))}</p>

                <h4>${i18n.t('admin.bioProfileHeading')}</h4>
                <p>${h.profile?.bio || `<em>${i18n.t('admin.noBio')}</em>`}</p>
                <p>${i18n.t('admin.verifiedLabel')} ${escapeHtml(h.profile?.verified ? i18n.t('admin.yes') : i18n.t('admin.no'))}</p>
              </div>

              <div>
                <h4>${i18n.t('admin.accountHeading')}</h4>
                <p>${i18n.t('admin.memberSince')} ${h.created_at ? new Date(h.created_at).toLocaleDateString(i18n.currentLang) : i18n.t('admin.na')}</p>
                <p>${i18n.t('admin.lastLogin')} ${h.auth?.last_login ? new Date(h.auth.last_login).toLocaleDateString(i18n.currentLang) : i18n.t('admin.never')}</p>
                ${h.host_status === 'rejected' && h.host_status_reason ? `<h4>${i18n.t('admin.rejectionReasonHeading')}</h4><p>${escapeHtml(h.host_status_reason)}</p>` : ''}
              </div>
            </div>
          </div>

          <div class="property-actions">
            ${h.host_status === 'pending' ? `
              <button data-action="approveHost" data-arg="${h._id}" class="btn btn-success btn-sm">${i18n.t('admin.approveBtn')}</button>
              <button data-action="rejectHost" data-arg="${h._id}" class="btn btn-danger btn-sm">${i18n.t('admin.rejectBtn')}</button>
            ` : ''}
            ${h.host_status === 'approved' && h.status !== 'suspended' ? `
              <button data-action="suspendHost" data-arg="${h._id}" class="btn btn-danger btn-sm">${i18n.t('admin.suspendBtn')}</button>
            ` : ''}
            ${h.status === 'suspended' ? `
              <button data-action="reactivateHost" data-arg="${h._id}" class="btn btn-success btn-sm">${i18n.t('admin.reactivateBtn')}</button>
            ` : ''}
            <a href="/messages/new?owner=${h._id}" data-link class="btn btn-outline btn-sm">${i18n.t('chat.write')}</a>
            <button data-action="deleteHost" data-arg="${h._id}" class="btn btn-danger btn-sm">${i18n.t('admin.deleteBtn')}</button>
          </div>
        </div>
      `).join('');

      window.toggleHostDetail = (id) => {
        const panel = document.getElementById(`host-detail-${id}`);
        if (panel) panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
      };
    } catch (error) {
      list.innerHTML = `<p class="error">${i18n.t('admin.errorLoadingHosts')}</p>`;
    }
  }
};

export default AdminUsersPage;
