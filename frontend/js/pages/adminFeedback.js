import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { paymentMethodsHtml } from '../utils/paymentMethods.js';
import { formatDate } from '../utils/formatters.js';
import { servicesDetailHtml, offerChangeLabel } from '../utils/propertyServices.js';
import { showAlert, askText } from '../utils/dialog.js';

const categoryLabel = (category) => {
  const key = `feedback.category${category.charAt(0).toUpperCase()}${category.slice(1)}`;
  const label = i18n.t(key);
  return label === key ? category : label;
};

const AdminFeedbackPage = {
  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn() || !auth.isAdmin()) {
      return `<div class="container"><p>${t('admin.accessDenied')}</p></div>`;
    }

    return `
      <div class="admin-feedback-page">
        <div class="container">
          <h1>${t('admin.feedbackManagementTitle')}</h1>
          
          <div class="dashboard-tabs">
            <button class="tab-btn active" data-tab="">${t('dashboard.all')}</button>
            <button class="tab-btn" data-tab="new">${t('property.new')}</button>
            <button class="tab-btn" data-tab="responded">${t('admin.respondedTab')}</button>
            <button class="tab-btn" data-tab="complaint">${t('admin.complaintsTab')}</button>
            <button class="tab-btn" data-tab="report">${t('report.adminTab')}</button>
          </div>
          
          <div id="feedback-list">
            <p class="loading">${t('admin.loadingFeedback')}</p>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    if (!auth.isLoggedIn() || !auth.isAdmin()) return;

    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        e.target.classList.add('active');
        this.loadFeedback(e.target.dataset.tab);
      });
    });

    await this.loadFeedback('');

    window.respondFeedback = async (id) => {
      const response = await askText(i18n.t('admin.enterYourResponse'));
      if (response) {
        try {
          await api.post(`/feedback/${id}/respond`, { response });
          await showAlert(i18n.t('admin.responseSent'));
          this.loadFeedback(document.querySelector('.tab-btn.active')?.dataset.tab || '');
        } catch (error) {
          await showAlert(i18n.t('common.errorPrefix') + error.message);
        }
      }
    };
  },

  // Reserva del reclamo y lo que el anfitrion declaraba cuando se reservo.
  complaintBookingHtml(b) {
    const t = (key) => i18n.t(key);
    return `
      <div class="complaint-booking">
        <p><strong>${escapeHtml(b.property_id?.name || t('booking.propertyFallback'))}</strong>
          · ${formatDate(b.check_in)} → ${formatDate(b.check_out)} · ${escapeHtml(i18n.t(`bookingCard.status.${b.status}`))}
          · <a href="/booking/summary/${b._id}" data-link>${t('bookingCard.viewDetails')}</a></p>
        ${b.offer_changed_at ? `<p class="offer-no">${t('admin.offerChangedLabel')} ${escapeHtml((b.offer_changes || []).map(offerChangeLabel).join(', '))}</p>` : ''}
        ${b.offer_snapshot ? `
          <details>
            <summary>${t('services.snapshotTitle')}${b.offer_accepted_at ? ` · ${t('admin.acceptedOn')} ${formatDate(b.offer_accepted_at)}` : ''}</summary>
            ${servicesDetailHtml(b.offer_snapshot.services, b.offer_snapshot.amenities, { headingTag: 'h4' })}
            ${paymentMethodsHtml(b.offer_snapshot.payment_methods) ? `<h4>${t('paymentMethods.title')}</h4>${paymentMethodsHtml(b.offer_snapshot.payment_methods, { notice: false })}` : ''}
          </details>` : `<p><em>${t('admin.noSnapshot')}</em></p>`}
      </div>`;
  },

  // De donde viene el reporte: la conversacion o la reserva.
  reportHtml(f) {
    const event = f.experience_booking_id;
    const from = f.user_id?.role ? ` · ${escapeHtml(i18n.t(`drawer.role.${f.user_id.role}`))}` : '';
    return `
      <p><strong>${escapeHtml(i18n.t(`report.reasons.${f.report_reason}`))}</strong>${from}</p>
      ${f.chat_id ? `<p><a href="/messages/${f.chat_id}" data-link>${i18n.t('report.seeChat')}</a></p>` : ''}
      ${f.booking_id ? this.complaintBookingHtml(f.booking_id) : ''}
      ${event ? `<p><strong>${escapeHtml(event.experience_id?.title || i18n.t('experience.fallbackTitle'))}</strong>
        · ${formatDate(event.experience_id?.date)} · ${escapeHtml(i18n.t(`bookingCard.status.${event.status}`))}</p>` : ''}`;
  },

  async loadFeedback(status) {
    const list = document.getElementById('feedback-list');
    list.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;

    try {
      // «Reclamos» y «Reportes» filtran por categoria; las demas, por estado.
      const url = ['complaint', 'report'].includes(status) ? `/feedback?category=${status}`
        : status ? `/feedback?status=${status}` : '/feedback';
      const response = await api.get(url);
      const feedback = response.data?.feedback || [];

      if (feedback.length === 0) {
        list.innerHTML = `<p class="no-results">${i18n.t('admin.noFeedbackFound')}</p>`;
        return;
      }

      list.innerHTML = feedback.map(f => `
        <div class="property-list-item">
          <div class="property-info">
            <h3>${{ complaint: i18n.t('admin.complaintLabel'), report: i18n.t('report.adminLabel') }[f.category] || escapeHtml(categoryLabel(f.category))}</h3>
            <p>${escapeHtml(f.message)}</p>
            ${f.category === 'complaint' && f.booking_id ? this.complaintBookingHtml(f.booking_id) : ''}
            ${f.category === 'report' ? this.reportHtml(f) : ''}
            <p style="font-size:var(--fs-sm);color:var(--text-light);">${i18n.t('admin.fromLabel')} ${escapeHtml(f.user_id?.name || i18n.t('admin.unknownFallback'))} - ${new Date(f.created_at).toLocaleDateString(i18n.currentLang)}</p>
            ${f.admin_response ? `<p><strong>${i18n.t('admin.adminResponseLabel')}</strong> ${escapeHtml(f.admin_response)}</p>` : ''}
          </div>
          <div class="property-actions">
            ${!f.admin_response ? `<button data-action="respondFeedback" data-arg="${f._id}" class="btn btn-primary btn-sm">${i18n.t('admin.respondBtn')}</button>` : ''}
          </div>
        </div>
      `).join('');
    } catch (error) {
      list.innerHTML = `<p class="error">${i18n.t('admin.errorLoadingFeedback')}</p>`;
    }
  }
};

export default AdminFeedbackPage;
