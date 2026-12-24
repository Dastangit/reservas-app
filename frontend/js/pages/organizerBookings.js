import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { formatExperiencePrice, formatExperienceDate, formatExperienceTime } from '../utils/formatters.js';
import { reviewButton } from '../utils/reviews.js';
import { escapeHtml } from '../utils/escape.js';
import { statusLabel } from '../utils/statusLabel.js';
import {
  bookingErrorText, CLOSED_STATUSES, deadlineHtml, hasOpenCase, isLateEventCancel, isRequestOverdue, rejectionReasonText, standingHtml,
} from '../utils/bookingRequest.js';
import { reportHtml } from '../components/ReportBox.js';
import { bookingChatButton } from '../utils/chat.js';
import { cancelledByOwnerHtml, caseHtml, initCaseActions } from '../components/NoShowCase.js';
import { commissionNoticeSlot, loadCommissionNotice } from '../components/CommissionNotice.js';
import { showAlert, askConfirm, askText } from '../utils/dialog.js';

const OrganizerBookingsPage = {
  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn() || !auth.isOrganizer()) {
      return `<div class="container"><p>${t('organizer.accessDenied')}</p></div>`;
    }

    return `
      <div class="host-reservations-page">
        <div class="container">
          <h1>${t('organizer.bookingsTitle')}</h1>
          <p class="subtitle">${t('eventRequest.organizerIntro')}</p>
          ${commissionNoticeSlot()}

          <div class="dashboard-tabs">
            <button class="tab-btn active" data-tab="all">${t('dashboard.all')}</button>
            <button class="tab-btn" data-tab="pending_approval">${t('dashboard.pending')}</button>
            <button class="tab-btn" data-tab="approved">${t('host.tabActive')}</button>
            <button class="tab-btn" data-tab="completed">${t('dashboard.completed')}</button>
            <button class="tab-btn" data-tab="closed">${t('bookingRequest.tabClosed')}</button>
          </div>

          <div id="organizer-bookings-list">
            <p class="loading">${t('common.loading')}</p>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    if (!auth.isLoggedIn() || !auth.isOrganizer()) return;

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.load();
      });
    });

    // Tras cada accion se recarga, tambien si fallo: el estado pudo cambiar
    // (caduco, el cliente cancelo, ya no quedan plazas).
    window.approveOrganizerBooking = async (id) => {
      if (!await askConfirm(i18n.t('eventRequest.acceptConfirm'))) return;
      try {
        const res = await api.post(`/organizer/experience-bookings/${id}/approve`);
        const others = res.data?.auto_rejected || 0;
        await showAlert(i18n.t('bookingRequest.accepted')
          + (others ? ` ${i18n.t('eventRequest.autoRejected').replace('{n}', others)}` : ''));
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + bookingErrorText(error));
      }
      await this.load();
    };

    window.rejectOrganizerBooking = async (id) => {
      const reason = await askText(i18n.t('bookingRequest.declineReason'));
      if (reason === null) return;
      try {
        await api.post(`/organizer/experience-bookings/${id}/reject`, { reason: reason.trim() });
        await showAlert(i18n.t('bookingRequest.declined'));
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + bookingErrorText(error));
      }
      await this.load();
    };

    window.completeOrganizerBooking = async (id) => {
      if (!await askConfirm(i18n.t('organizer.markCompletedConfirm'))) return;
      try {
        await api.post(`/organizer/experience-bookings/${id}/complete`);
        await this.load();
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + bookingErrorText(error));
      }
    };

    initCaseActions(() => this.load());
    loadCommissionNotice();
    await this.load();
  },

  async load() {
    const list = document.getElementById('organizer-bookings-list');
    try {
      const response = await api.get('/organizer/experience-bookings');
      const tab = document.querySelector('.tab-btn.active')?.dataset.tab || 'all';
      const bookings = (response.data?.bookings || []).filter((b) => {
        if (tab === 'all') return true;
        if (tab === 'closed') return CLOSED_STATUSES.includes(b.status);
        return b.status === tab;
      });

      if (bookings.length === 0) {
        list.innerHTML = `<p class="no-results">${i18n.t('organizer.noBookingsYouHave')}</p>`;
        return;
      }

      list.innerHTML = bookings.map((b) => {
        const paymentSummary = (b.payment_info || [])
          .map((p) => `${p.num_spots}x ${p.audience === 'local' ? i18n.t('organizer.audienceLocal') : i18n.t('organizer.audienceTourist')} ${formatExperiencePrice(p.amount, p.currency)}`)
          .join(', ');

        const contact = [b.tourist_data?.phone, b.tourist_data?.email].filter(Boolean).join(' · ');
        const canAnswer = b.status === 'pending_approval' && !isRequestOverdue(b);

        return `
          <div class="booking-card">
            <div class="booking-card-header">
              <h3>${escapeHtml(b.experience_id?.title || i18n.t('experience.fallbackTitle'))}</h3>
              <span class="booking-status ${escapeHtml(b.status)}">${escapeHtml(statusLabel('bookingCard.status', b.status))}</span>
            </div>
            <div class="booking-card-body">
              <p>${b.experience_id?.date ? `${formatExperienceDate(b.experience_id.date, b.experience_id.timezone)} ${formatExperienceTime(b.experience_id.date, b.experience_id.timezone)}` : ''}</p>
              <p>${escapeHtml(paymentSummary)}</p>
              <div class="booking-tourist">
                <p><strong>${i18n.t('bookingCard.tourist')}:</strong> ${escapeHtml(b.tourist_data?.name || i18n.t('host.touristFallback'))}</p>
                ${contact ? `<p><strong>${i18n.t('bookingCard.contact')}:</strong> ${escapeHtml(contact)}</p>` : ''}
                ${b.status === 'pending_approval' ? `<p class="field-hint">${i18n.t('bookingCard.contactAfterApproval')}</p>` : ''}
              </div>
              ${standingHtml(b.tourist_standing)}
              ${deadlineHtml(b, 'host')}
              ${b.status === 'rejected' && b.rejection_reason ? `<p class="field-hint">${escapeHtml(rejectionReasonText(b.rejection_reason))}</p>` : ''}
              ${cancelledByOwnerHtml(b, 'owner')}
            </div>
            ${canAnswer ? `
              <div class="booking-card-actions">
                <button class="btn btn-success btn-sm" data-action="approveOrganizerBooking" data-arg="${b._id}">${i18n.t('bookingRequest.accept')}</button>
                <button class="btn btn-danger btn-sm" data-action="rejectOrganizerBooking" data-arg="${b._id}">${i18n.t('bookingRequest.decline')}</button>
              </div>` : ''}
            ${b.status === 'approved' && !hasOpenCase(b) ? `
              <div class="booking-card-actions">
                <button class="btn btn-primary btn-sm" data-action="completeOrganizerBooking" data-arg="${b._id}">${i18n.t('organizer.markCompletedBtn')}</button>
              </div>` : ''}
          <div class="booking-card-actions">${bookingChatButton('event', b, 'owner')}${reviewButton('event', b)}</div>
            ${caseHtml('event', b, 'owner', { late: isLateEventCancel(b) })}
          ${reportHtml({ service: 'event', booking: b._id })}
          </div>
        `;
      }).join('');
    } catch (error) {
      list.innerHTML = `<p class="error">${i18n.t('dashboard.errorLoading')}</p>`;
    }
  },
};

export default OrganizerBookingsPage;
