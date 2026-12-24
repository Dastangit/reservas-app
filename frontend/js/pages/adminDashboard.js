import api from '../api.js';
import { formatCurrency } from '../utils/formatters.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { formatPlace } from '../utils/places.js';
import { loadPendingCounts } from '../components/Header.js';
import { panelLinks } from '../components/PanelLinks.js';
import { showAlert, askText } from '../utils/dialog.js';

const AdminDashboardPage = {
  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn() || !auth.isAdmin()) {
      return `<div class="container"><p>${t('admin.accessDenied')}</p></div>`;
    }

    return `
      <div class="admin-dashboard">
        <div class="container">
          <h1>${t('admin.dashboard')}</h1>
          
          <div class="dashboard-stats">
            <div class="stat-card">
              <h3>${t('admin.totalProperties')}</h3>
              <p class="stat-number" id="total-properties">-</p>
            </div>
            <div class="stat-card">
              <h3>${t('admin.pendingProperties')}</h3>
              <p class="stat-number" id="pending-properties">-</p>
            </div>
            <div class="stat-card">
              <h3>${t('admin.pendingHosts')}</h3>
              <p class="stat-number" id="pending-hosts">-</p>
            </div>
            <div class="stat-card">
              <h3>${t('admin.totalUsers')}</h3>
              <p class="stat-number" id="total-users">-</p>
            </div>
          </div>
          
          ${panelLinks('admin')}
          
          <div class="pending-section">
            <h2>${t('admin.pendingHostApprovals')}</h2>
            <div id="pending-hosts-list">
              <p class="loading">${t('common.loading')}</p>
            </div>
          </div>

          <div class="pending-section">
            <h2>${t('admin.pendingProperties')}</h2>
            <div id="pending-properties-list">
              <p class="loading">${t('common.loading')}</p>
            </div>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    if (!auth.isLoggedIn() || !auth.isAdmin()) return;
    const t = (key) => i18n.t(key);
    loadPendingCounts();

    try {
      const [dashRes, hostsRes, propsRes] = await Promise.all([
        api.get('/admin/dashboard'),
        api.get('/admin/hosts?host_status=pending'),
        api.get('/admin/properties?status=pending_approval'),
      ]);

      const stats = dashRes.data?.stats;
      if (stats) {
        document.getElementById('total-properties').textContent = stats.total_properties;
        document.getElementById('pending-properties').textContent = stats.pending_approvals_properties;
        document.getElementById('total-users').textContent = stats.total_users;
      }

      const pendingHosts = hostsRes.data?.hosts || [];
      document.getElementById('pending-hosts').textContent = pendingHosts.length;

      const hostsListEl = document.getElementById('pending-hosts-list');
      if (pendingHosts.length === 0) {
        hostsListEl.innerHTML = `<p>${t('admin.noPendingHostApprovals')}</p>`;
      } else {
        hostsListEl.innerHTML = pendingHosts.map(h => `
          <div class="booking-list-item">
            <span>${escapeHtml(h.name)}</span>
            <span>${escapeHtml(h.email || h.phone)}</span>
            <span>${new Date(h.created_at).toLocaleDateString(i18n.currentLang)}</span>
            <button data-action="approveHost" data-arg="${h._id}" class="btn btn-success btn-sm">${t('admin.approveBtn')}</button>
            <button data-action="rejectHost" data-arg="${h._id}" class="btn btn-danger btn-sm">${t('admin.rejectBtn')}</button>
          </div>
        `).join('');
      }

      const pendingProps = propsRes.data?.properties || [];
      const propsListEl = document.getElementById('pending-properties-list');
      if (pendingProps.length === 0) {
        propsListEl.innerHTML = `<p>${t('admin.noPendingProperties')}</p>`;
      } else {
        propsListEl.innerHTML = pendingProps.map(p => `
          <div class="booking-list-item">
            <span>${escapeHtml(p.name)}</span>
            <span>${escapeHtml(p.host_id?.name || t('admin.hostFallback'))}</span>
            <span>${escapeHtml(formatPlace(p.location))}</span>
            <button data-action="approveProperty" data-arg="${p._id}" class="btn btn-success btn-sm">${t('admin.approveBtn')}</button>
            <button data-action="rejectProperty" data-arg="${p._id}" class="btn btn-danger btn-sm">${t('admin.rejectBtn')}</button>
          </div>
        `).join('');
      }

      window.approveHost = async (id) => {
        try {
          await api.post(`/admin/hosts/${id}/approve`);
          await showAlert(i18n.t('admin.hostApproved'));
          window.location.reload();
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
            window.location.reload();
          } catch (error) {
            await showAlert(i18n.t('common.errorPrefix') + error.message);
          }
        }
      };

      window.approveProperty = async (id) => {
        try {
          await api.post(`/admin/properties/${id}/approve`);
          await showAlert(i18n.t('admin.propertyApproved'));
          window.location.reload();
        } catch (error) {
          await showAlert(i18n.t('common.errorPrefix') + error.message);
        }
      };

      window.rejectProperty = async (id) => {
        const reason = await askText(i18n.t('admin.enterRejectionReason'));
        if (reason !== null) {
          try {
            await api.post(`/admin/properties/${id}/reject`, { reason });
            await showAlert(i18n.t('admin.propertyRejected'));
            window.location.reload();
          } catch (error) {
            await showAlert(i18n.t('common.errorPrefix') + error.message);
          }
        }
      };
    } catch (error) {
      console.error('Error loading dashboard:', error);
    }
  }
};

export default AdminDashboardPage;
