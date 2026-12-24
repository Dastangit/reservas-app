import api from '../api.js';
import { formatCurrency, formatDate } from '../utils/formatters.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { reviewButton } from '../utils/reviews.js';
import { escapeHtml } from '../utils/escape.js';
import { paymentMethodsHtml } from '../utils/paymentMethods.js';
import { statusLabel } from '../utils/statusLabel.js';
import {
  bookingErrorText, canCancelBooking, deadlineHtml, isLateCancel, rejectionReasonText,
} from '../utils/bookingRequest.js';
import { reportHtml } from '../components/ReportBox.js';
import { bookingChatButton } from '../utils/chat.js';
import { cancelledByOwnerHtml, caseHtml, initCaseActions } from '../components/NoShowCase.js';
import {
  servicesDetailHtml, offerChangedNoticeHtml, canComplain, complaintUrl,
} from '../utils/propertyServices.js';
import { showAlert, askConfirm } from '../utils/dialog.js';

const BookingSummaryPage = {
  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn()) {
      return `<div class="container"><p>${t('booking.loginRequiredView')}</p></div>`;
    }

    const bookingId = this._params?.id;

    try {
      const response = await api.get(`/bookings/${bookingId}`);
      const booking = response.data?.booking;

      if (!booking) {
        return `<div class="container"><p class="error">${t('booking.bookingNotFound')}</p></div>`;
      }

      const side = { tourist: 'client', host: 'owner' }[auth.getRole()];

      return `
        <div class="booking-summary-page">
          <div class="container">
            <h1>${t('booking.detailsTitle')}</h1>
            
            <div class="booking-detail-card">
              <div class="booking-header">
                <h2>${escapeHtml(booking.property_id?.name || t('booking.propertyFallback'))}</h2>
                <span class="status-badge ${escapeHtml(booking.status)}">
                  ${escapeHtml(statusLabel('bookingCard.status', booking.status))}
                </span>
              </div>
              
              ${deadlineHtml(booking, 'tourist')}
              ${booking.status === 'expired' ? `<p>${t('confirmation.status.expired.message')}</p>` : ''}
              ${booking.status === 'rejected' && booking.rejection_reason ? `<p><strong>${t('confirmation.reason')}</strong> ${escapeHtml(rejectionReasonText(booking.rejection_reason))}</p>` : ''}
              ${side ? cancelledByOwnerHtml(booking, side) : ''}
              ${side ? caseHtml('stay', booking, side, { late: side === 'owner' && isLateCancel(booking) }) : ''}
              ${side ? `<div class="booking-card-actions">${bookingChatButton('stay', booking, side)}</div>${reportHtml({ service: 'stay', booking: booking._id })}` : ''}
              ${offerChangedNoticeHtml(booking)}

              <div class="booking-body">
                <div class="detail-section">
                  <h3>${t('booking.dates')}</h3>
                  <p><strong>${t('booking.checkIn')}:</strong> ${formatDate(booking.check_in)}</p>
                  <p><strong>${t('booking.checkOut')}:</strong> ${formatDate(booking.check_out)}</p>
                  <p><strong>${t('booking.nights')}:</strong> ${booking.num_nights}</p>
                </div>
                
                <div class="detail-section">
                  <h3>${t('booking.guests')}</h3>
                  <p>${booking.num_guests} ${t('booking.guestWord')}</p>
                </div>
                
                <div class="detail-section">
                  <h3>${t('booking.payment')}</h3>
                  <p><strong>${t('booking.totalAmount')}</strong> ${formatCurrency(booking.total_amount)}</p>
                  <p><strong>${t('booking.paymentOption')}</strong> ${booking.payment_option === 'full_payment' ? t('booking.fullPayment') : t('booking.dailyPayment')}</p>
                  <p class="field-hint">${t('booking.payHostNote')}</p>
                  ${paymentMethodsHtml(booking.offer_snapshot?.payment_methods) ? `<p><strong>${t('paymentMethods.title')}:</strong></p>${paymentMethodsHtml(booking.offer_snapshot.payment_methods)}` : ''}
                </div>
                
                <div class="detail-section">
                  <h3>${t('booking.contactInfo')}</h3>
                  <p><strong>${t('auth.name')}:</strong> ${escapeHtml(booking.tourist_data?.name || 'N/A')}</p>
                  <p><strong>${t('auth.email')}:</strong> ${escapeHtml(booking.tourist_data?.email || 'N/A')}</p>
                  <p><strong>${escapeHtml(t('booking.phoneLabel').replace(' (WhatsApp) *', ''))}:</strong> ${escapeHtml(booking.tourist_data?.phone || 'N/A')}</p>
                </div>
                
                ${canCancelBooking(booking) && auth.getRole() === 'tourist' ? `
                  <div class="booking-actions">
                    ${booking.status === 'approved' ? `<p class="field-hint">${t(isLateCancel(booking) ? 'bookingRequest.cancelLateHint' : 'bookingRequest.cancelHint')}</p>` : ''}
                    <button data-action="cancelBooking" data-arg="${booking._id}" data-arg2="${isLateCancel(booking) ? 'late' : ''}" class="btn btn-danger">${t('booking.cancelBookingBtn')}</button>
                  </div>
                ` : ''}
                
                ${booking.actions?.review ? `<div class="booking-actions">${reviewButton('stay', booking)}</div>` : ''}

                ${booking.offer_snapshot ? `
                  <div class="detail-section property-offer">
                    <h3>${t('services.snapshotTitle')}</h3>
                    <p class="field-hint">${t('services.snapshotHint')}</p>
                    ${servicesDetailHtml(booking.offer_snapshot.services, booking.offer_snapshot.amenities, { headingTag: 'h4' })}
                  </div>
                ` : ''}

                ${canComplain(booking) && auth.getRole() === 'tourist' ? `
                  <div class="booking-actions">
                    <a href="${complaintUrl(booking)}" data-link class="btn btn-outline">${t('services.complainBtn')}</a>
                  </div>
                ` : ''}
              </div>
              
              <div class="booking-contact">
                <h3>${t('confirmation.contactAdmin')}</h3>
                <p>Email: ${escapeHtml(window.APP_CONFIG?.admin_email || 'elysio.support@gmail.com')}</p>
              </div>
            </div>
          </div>
        </div>
      `;
    } catch (error) {
      return `<div class="container"><p class="error">${t('booking.errorLoadingDetails')}</p></div>`;
    }
  },

  init() {
    initCaseActions(() => window.rerenderCurrentPage());

    window.cancelBooking = async (bookingId, late) => {
      if (await askConfirm(i18n.t(late === 'late' ? 'bookingRequest.cancelLateConfirm' : 'booking.confirmCancel'))) {
        try {
          await api.post(`/bookings/${bookingId}/cancel`);
          await showAlert(i18n.t('booking.cancelled'));
          window.location.href = '/dashboard';
        } catch (error) {
          await showAlert(i18n.t('booking.cancelFailed') + bookingErrorText(error));
        }
      }
    };
  }
};

export default BookingSummaryPage;
