import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { formatExperiencePrice } from '../utils/formatters.js';
import { escapeHtml } from '../utils/escape.js';
import { statusLabel } from '../utils/statusLabel.js';
import { bookingErrorText, hasOpenCase } from '../utils/bookingRequest.js';
import { showAlert, askText } from '../utils/dialog.js';

const AdminExperienceBookingsPage = {
  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn() || !auth.isAdmin()) {
      return `<div class="container"><p>${t('admin.accessDenied')}</p></div>`;
    }

    return `
      <div class="admin-properties-page">
        <div class="container">
          <h1>${t('admin.experienceBookingsTitle')}</h1>
          <p class="subtitle">${t('eventRequest.adminIntro')}</p>

          <div class="dashboard-tabs">
            <button class="tab-btn active" data-action="filterExpBookings" data-arg="">${t('dashboard.all')}</button>
            <button class="tab-btn" data-action="filterExpBookings" data-arg="pending_approval">${t('dashboard.pending')}</button>
            <button class="tab-btn" data-action="filterExpBookings" data-arg="approved">${t('dashboard.approved')}</button>
          </div>

          <div id="exp-bookings-list">
            <p class="loading">${t('common.loading')}</p>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    if (!auth.isLoggedIn() || !auth.isAdmin()) return;

    window.filterExpBookings = async (status) => {
      document.querySelectorAll('.tab-btn').forEach((btn) => btn.classList.remove('active'));
      event.target.classList.add('active');
      await this.load(status);
    };

    window.approveExpBooking = async (id) => {
      try {
        await api.post(`/admin/experience-bookings/${id}/approve`);
        await this.load('');
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + bookingErrorText(error));
      }
    };

    window.rejectExpBooking = async (id) => {
      const reason = await askText(i18n.t('admin.enterRejectionReason'));
      if (reason === null) return;
      try {
        await api.post(`/admin/experience-bookings/${id}/reject`, { reason });
        await this.load('');
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + bookingErrorText(error));
      }
    };

    window.contactOrganizerAboutBooking = async (id) => {
      try {
        const response = await api.get(`/admin/experience-bookings/${id}/organizer-whatsapp-link`);
        window.open(response.data.url, '_blank');
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + error.message);
      }
    };

    window.contactTouristAboutBooking = async (id) => {
      try {
        const response = await api.get(`/admin/experience-bookings/${id}/tourist-contact-links`);
        if (response.data.whatsapp_url) window.open(response.data.whatsapp_url, '_blank');
        else if (response.data.mailto_url) window.open(response.data.mailto_url, '_blank');
        else await showAlert(i18n.t('admin.touristNoContact'));
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + error.message);
      }
    };

    await this.load('');
  },

  async load(status) {
    const list = document.getElementById('exp-bookings-list');
    list.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;

    try {
      const url = status ? `/admin/experience-bookings?status=${status}` : '/admin/experience-bookings';
      const response = await api.get(url);
      const bookings = response.data?.bookings || [];

      if (bookings.length === 0) {
        list.innerHTML = `<p class="no-results">${i18n.t('admin.noExpBookingsFound')}</p>`;
        return;
      }

      list.innerHTML = bookings.map((b) => {
        const paymentSummary = (b.payment_info || [])
          .map((p) => `${p.num_spots}x ${p.audience === 'local' ? i18n.t('organizer.audienceLocal') : i18n.t('organizer.audienceTourist')} ${formatExperiencePrice(p.amount, p.currency)}`)
          .join(', ');

        const hoursLeft = b.status === 'pending_approval'
          ? Math.max(0, Math.round((new Date(b.respond_by || b.hold_expires_at) - new Date()) / (1000 * 60 * 60)))
          : null;

        return `
          <div class="property-list-item">
            <div class="property-info">
              <h3>${escapeHtml(b.experience_id?.title || i18n.t('experience.fallbackTitle'))}</h3>
              <p>${escapeHtml(b.tourist_id?.name || i18n.t('host.touristFallback'))} (${escapeHtml(b.tourist_id?.email || i18n.t('admin.noEmail'))}) · ${b.num_spots} ${i18n.t('experience.spotsWord')}</p>
              <p style="font-size:var(--fs-xs);color:var(--text-light);">${escapeHtml(paymentSummary)}</p>
              <span class="status-badge ${escapeHtml(b.status)}">${escapeHtml(statusLabel('bookingCard.status', b.status))}</span>
              ${hasOpenCase(b) ? `<a href="/admin/cases" data-link>${escapeHtml(i18n.t('noShow.adminOpen'))}</a>` : ''}
              ${hoursLeft !== null ? `<span style="font-size:var(--fs-xs);color:var(--text-light);">${i18n.t('admin.expiresInPrefix')}${hoursLeft}${i18n.t('admin.expiresInSuffix')}</span>` : ''}
            </div>
            <div class="property-actions">
              ${b.status === 'pending_approval' ? `
                <button data-action="approveExpBooking" data-arg="${b._id}" class="btn btn-success btn-sm">${i18n.t('admin.approveBtn')}</button>
                <button data-action="rejectExpBooking" data-arg="${b._id}" class="btn btn-danger btn-sm">${i18n.t('admin.rejectBtn')}</button>
              ` : ''}
              ${b.status === 'approved' ? `
                <button data-action="contactOrganizerAboutBooking" data-arg="${b._id}" class="btn btn-outline btn-sm">${i18n.t('admin.whatsappOrganizerBtn')}</button>
                <button data-action="contactTouristAboutBooking" data-arg="${b._id}" class="btn btn-outline btn-sm">${i18n.t('admin.notifyTouristBtn')}</button>
              ` : ''}
              ${b.status === 'rejected' ? `
                <button data-action="contactTouristAboutBooking" data-arg="${b._id}" class="btn btn-outline btn-sm">${i18n.t('admin.notifyTouristBtn')}</button>
              ` : ''}
            </div>
          </div>
        `;
      }).join('');
    } catch (error) {
      list.innerHTML = `<p class="error">${i18n.t('admin.errorLoadingExpBookings')}</p>`;
    }
  },
};

export default AdminExperienceBookingsPage;
