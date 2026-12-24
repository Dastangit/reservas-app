import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { paymentMethodsHtml } from '../utils/paymentMethods.js';
import { servicesDetailHtml } from '../utils/propertyServices.js';
import { formatPlace } from '../utils/places.js';
import { formatCurrency } from '../utils/formatters.js';
import { statusLabel } from '../utils/statusLabel.js';
import { showAlert, askConfirm, askText } from '../utils/dialog.js';

const AdminPropertiesPage = {
  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn() || !auth.isAdmin()) {
      return `<div class="container"><p>${t('admin.accessDenied')}</p></div>`;
    }

    return `
      <div class="admin-properties-page">
        <div class="container">
          <h1>${t('admin.propertyManagementTitle')}</h1>
          
          <div class="dashboard-tabs">
            <button class="tab-btn active" data-action="filterProps" data-arg="">${t('dashboard.all')}</button>
            <button class="tab-btn" data-action="filterProps" data-arg="pending_approval">${t('dashboard.pending')}</button>
            <button class="tab-btn" data-action="filterProps" data-arg="active">${t('host.tabActive')}</button>
            <button class="tab-btn" data-action="filterProps" data-arg="rejected">${t('statusLabel.tabs.rejected')}</button>
          </div>
          
          <div id="properties-list">
            <p class="loading">${t('search.loadingProperties')}</p>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    if (!auth.isLoggedIn() || !auth.isAdmin()) return;

    window.filterProps = async (status) => {
      document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
      event.target.classList.add('active');
      await this.loadProperties(status);
    };

    window.approveProperty = async (id) => {
      try {
        await api.post(`/admin/properties/${id}/approve`);
        await showAlert(i18n.t('admin.propertyApproved'));
        await this.loadProperties('');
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
          await this.loadProperties('');
        } catch (error) {
          await showAlert(i18n.t('common.errorPrefix') + error.message);
        }
      }
    };

    window.adminDeleteProperty = async (id) => {
      if (await askConfirm(i18n.t('admin.deletePropertyConfirm'))) {
        try {
          await api.delete(`/admin/properties/${id}`);
          await showAlert(i18n.t('admin.propertyDeleted'));
          await this.loadProperties('');
        } catch (error) {
          await showAlert(i18n.t('common.errorPrefix') + error.message);
        }
      }
    };

    await this.loadProperties('');
  },

  async loadProperties(status) {
    const list = document.getElementById('properties-list');
    list.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;

    try {
      const url = status ? `/admin/properties?status=${status}` : '/admin/properties';
      const response = await api.get(url);
      const properties = response.data?.properties || [];

      if (properties.length === 0) {
        list.innerHTML = `<p class="no-results">${i18n.t('admin.noPropertiesFound')}</p>`;
        return;
      }

      list.innerHTML = properties.map(p => `
        <div class="property-list-item">
          <div class="property-list-item-summary" data-action="togglePropertyDetail" data-arg="${p._id}">
            <img loading="lazy" src="${escapeHtml(p.images?.[0]?.url || '/assets/placeholder.svg')}" alt="${escapeHtml(p.name)}">
            <div class="property-info">
              <h3>${escapeHtml(p.name)}</h3>
              <p>${escapeHtml(formatPlace(p.location))} · ${formatCurrency(p.price_per_night)}${i18n.t('property.perNight')}</p>
              <p>${i18n.t('admin.hostLabel')} ${escapeHtml(p.host_id?.name || i18n.t('admin.unknownFallback'))}</p>
              <span class="status-badge ${escapeHtml(p.status)}">${escapeHtml(statusLabel('statusLabel.property', p.status))}</span>
              ${p.changes_pending_review ? `<span class="status-badge pending_approval">${i18n.t('admin.changesPendingReview')}</span>` : ''}
            </div>
            <button type="button" class="btn btn-outline btn-sm property-detail-toggle">${i18n.t('admin.viewDetail')}</button>
          </div>

          <div class="property-detail-panel" id="detail-${p._id}" style="display:none;">
            <div class="property-detail-grid">
              <div>
                <h4>${i18n.t('property.description')}</h4>
                <p>${p.description ? escapeHtml(p.description) : `<em>${i18n.t('admin.noDescription')}</em>`}</p>

                <h4>${i18n.t('propertyForm.locationSection')}</h4>
                <p>${escapeHtml([p.location?.address, p.location?.neighborhood, formatPlace(p.location)].filter(Boolean).join(', ') || i18n.t('admin.notSpecified'))}</p>

                <h4>${i18n.t('propertyForm.detailsSection')}</h4>
                <p>${i18n.t('admin.typeLabel')} ${escapeHtml(p.type || i18n.t('admin.na'))} · ${i18n.t('admin.maxGuestsShort')} ${p.max_guests || i18n.t('admin.na')} · ${i18n.t('admin.bedroomsShort')} ${p.bedrooms ?? i18n.t('admin.na')} · ${i18n.t('admin.bathroomsShort')} ${p.bathrooms ?? i18n.t('admin.na')}</p>
                ${p.bed_types?.length ? `<p>${i18n.t('admin.bedsLabel')} ${escapeHtml(p.bed_types.join(', '))}</p>` : ''}

                <h4>${i18n.t('services.detailTitle')}</h4>
                ${p.services?.items?.length ? '' : `<p class="offer-no">${i18n.t('admin.servicesMissing')}</p>`}
                ${servicesDetailHtml(p.services, p.amenities, { headingTag: 'h5' }) || `<p><em>${i18n.t('admin.noneSpecified')}</em></p>`}

                <h4>${i18n.t('paymentMethods.title')}</h4>
                ${paymentMethodsHtml(p.payment_methods, { notice: false }) || `<p class="offer-no">${i18n.t('paymentMethods.missingAdmin')}</p>`}

                <h4>${i18n.t('admin.paymentOptionsAcceptedHeading')}</h4>
                <p>${p.payment_options?.length ? p.payment_options.join(', ') : `<em>${i18n.t('admin.none')}</em>`}</p>

                ${p.status === 'rejected' && p.rejection_reason ? `<h4>${i18n.t('admin.rejectionReasonHeading')}</h4><p>${escapeHtml(p.rejection_reason)}</p>` : ''}
              </div>

              <div>
                <h4>${i18n.t('admin.hostContactHeading')}</h4>
                <p>${escapeHtml(p.host_id?.name || i18n.t('admin.unknownFallback'))}</p>
                <p>${escapeHtml(p.host_id?.email || i18n.t('admin.noEmail'))}</p>
                <p>${escapeHtml(p.host_id?.phone || p.host_id?.whatsapp_phone || i18n.t('admin.noPhone'))}</p>

                <h4>${i18n.t('admin.photosHeading')} (${p.images?.length || 0})</h4>
                <div class="property-detail-gallery">
                  ${p.images?.length ? p.images.map(img => `<img loading="lazy" src="${escapeHtml(img.url)}" alt="${escapeHtml(img.title || p.name)}">`).join('') : `<em>${i18n.t('admin.noPhotos')}</em>`}
                </div>
              </div>
            </div>
          </div>

          <div class="property-actions">
            ${p.status === 'pending_approval' || p.changes_pending_review ? `
              <button data-action="approveProperty" data-arg="${p._id}" class="btn btn-success btn-sm">${i18n.t('admin.approveBtn')}</button>
              <button data-action="rejectProperty" data-arg="${p._id}" class="btn btn-danger btn-sm">${i18n.t('admin.rejectBtn')}</button>
            ` : ''}
            <button data-action="adminDeleteProperty" data-arg="${p._id}" class="btn btn-danger btn-sm">${i18n.t('admin.deleteBtn')}</button>
          </div>
        </div>
      `).join('');

      window.togglePropertyDetail = (id) => {
        const panel = document.getElementById(`detail-${id}`);
        if (panel) panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
      };
    } catch (error) {
      list.innerHTML = `<p class="error">${i18n.t('search.errorLoading')}</p>`;
    }
  }
};

export default AdminPropertiesPage;
