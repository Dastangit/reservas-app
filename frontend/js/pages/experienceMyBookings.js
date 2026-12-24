import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { reviewButton } from '../utils/reviews.js';
import { escapeHtml } from '../utils/escape.js';
import { paymentMethodsHtml, eventPaymentChangedHtml } from '../utils/paymentMethods.js';
import { formatExperienceDate, formatExperienceTime } from '../utils/formatters.js';
import { statusLabel } from '../utils/statusLabel.js';
import { reportHtml } from '../components/ReportBox.js';
import { bookingChatButton } from '../utils/chat.js';
import { cancelledByOwnerHtml, caseHtml, initCaseActions } from '../components/NoShowCase.js';
import {
  bookingErrorText, canCancelEvent, deadlineHtml, isLateEventCancel, rejectionReasonText, timeLeft,
} from '../utils/bookingRequest.js';
import { showAlert, askConfirm } from '../utils/dialog.js';

const eventWhen = (exp) => (exp?.date
  ? `${formatExperienceDate(exp.date, exp.timezone)} ${formatExperienceTime(exp.date, exp.timezone)}` : '');

// Plaza de la lista de espera apartada por poco tiempo.
const claimHtml = (claim) => {
  const exp = claim.experience_id;
  if (!exp) return '';
  return `
    <div class="booking-card">
      <div class="booking-card-header"><h3>${escapeHtml(exp.title)}</h3></div>
      <div class="booking-card-body">
        <p>${eventWhen(exp)}</p>
        <p class="booking-deadline">${escapeHtml(i18n.t('eventRequest.claimNotice').replace('{n}', claim.num_spots_requested).replace('{left}', timeLeft(claim.claim_expires_at)))}</p>
      </div>
      <div class="booking-card-actions">
        <a class="btn btn-primary btn-sm" data-link href="/experiences/${exp._id}/waitlist/${claim._id}/claim">${i18n.t('experience.confirmSpotBtn')}</a>
      </div>
    </div>`;
};

const contactHtml = (organizer) => {
  const lines = [organizer?.whatsapp && `WhatsApp ${organizer.whatsapp}`, organizer?.email].filter(Boolean);
  return lines.length
    ? `<p><strong>${i18n.t('eventRequest.organizerContact')}:</strong> ${escapeHtml([organizer.name, ...lines].join(' · '))}</p>` : '';
};

const ExperienceMyBookingsPage = {
  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn()) {
      return `<div class="container"><p>${t('experience.loginRequiredSimple')}</p></div>`;
    }

    return `
      <div class="dashboard-page">
        <div class="container">
          <h1>${t('experience.myBookingsTitle')}</h1>
          <div id="experience-bookings-list" class="bookings-list">
            <p class="loading">${t('common.loading')}</p>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    if (!auth.isLoggedIn()) return;

    window.cancelExperienceBooking = async (id, late) => {
      if (!await askConfirm(i18n.t(late === '1' ? 'eventRequest.cancelLateConfirm' : 'experience.cancelConfirm'))) return;
      try {
        await api.post(`/experience-bookings/${id}/cancel`);
        await this.loadBookings();
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + bookingErrorText(error));
      }
    };

    initCaseActions(() => this.loadBookings());
    await this.loadBookings();
  },

  async loadBookings() {
    const list = document.getElementById('experience-bookings-list');
    if (!list) return;

    list.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;

    try {
      const response = await api.get('/experience-bookings');
      const bookings = response.data?.bookings || [];

      const claims = (response.data?.claims || []).map(claimHtml).join('');

      if (bookings.length === 0 && !claims) {
        list.innerHTML = `<p class="no-results">${i18n.t('experience.noBookingsYet')} <a href="/experiences" data-link>${i18n.t('experience.exploreExcursions')}</a></p>`;
        return;
      }

      list.innerHTML = claims + bookings.map((b) => `
        <div class="booking-card">
          <div class="booking-card-header">
            <h3>${escapeHtml(b.experience_id?.title || i18n.t('experience.fallbackTitle'))}</h3>
            <span class="booking-status ${escapeHtml(b.status)}">${escapeHtml(statusLabel('bookingCard.status', b.status))}</span>
          </div>
          <div class="booking-card-body">
            <p>${eventWhen(b.experience_id)}</p>
            <p>${b.num_spots} ${i18n.t('experience.spotsWord')}</p>
            ${contactHtml(b.organizer_id)}
            ${eventPaymentChangedHtml(b)}
            ${['pending_approval', 'approved'].includes(b.status) && paymentMethodsHtml(b.payment_methods) ? `<p><strong>${i18n.t('paymentMethods.title')}:</strong></p>${paymentMethodsHtml(b.payment_methods)}` : ''}
            ${deadlineHtml(b, 'eventTourist')}
            ${b.status === 'rejected' && b.rejection_reason ? `<p class="field-hint">${escapeHtml(rejectionReasonText(b.rejection_reason))}</p>` : ''}
            ${cancelledByOwnerHtml(b, 'client')}
            ${b.status === 'approved' && canCancelEvent(b) ? `<p class="field-hint">${i18n.t(isLateEventCancel(b) ? 'eventRequest.cancelLateHint' : 'eventRequest.cancelHint')}</p>` : ''}
          </div>
          ${canCancelEvent(b) ? `
            <div class="booking-card-actions">
              <button class="btn btn-danger btn-sm" data-action="cancelExperienceBooking" data-arg="${b._id}" data-arg2="${isLateEventCancel(b) ? '1' : '0'}">${i18n.t('common.cancel')}</button>
            </div>` : ''}
          <div class="booking-card-actions">${bookingChatButton('event', b, 'client')}${reviewButton('event', b)}</div>
          ${caseHtml('event', b, 'client')}
          ${reportHtml({ service: 'event', booking: b._id })}
        </div>
      `).join('');
    } catch (error) {
      list.innerHTML = `<p class="error">${i18n.t('experience.errorLoadingList')}</p>`;
    }
  },
};

export default ExperienceMyBookingsPage;
