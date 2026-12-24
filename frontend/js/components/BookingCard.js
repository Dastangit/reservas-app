import { formatDate, formatCurrency } from '../utils/formatters.js';
import { escapeHtml } from '../utils/escape.js';
import i18n from '../i18n.js';
import { offerChangedNoticeHtml, canComplain, complaintUrl } from '../utils/propertyServices.js';
import { directionsUrl, isPoint } from '../utils/map.js';
import {
  deadlineHtml, hasOpenCase, isLateCancel, isRequestOverdue, standingHtml,
} from '../utils/bookingRequest.js';
import { cancelledByOwnerHtml, caseHtml } from './NoShowCase.js';
import { reportHtml } from './ReportBox.js';
import { bookingChatButton } from '../utils/chat.js';

// La direccion exacta llega del backend solo con la reserva aprobada; antes,
// el turista sabe cuando la recibira (evita dudas y reclamos).
const exactLocationHtml = (booking) => {
  const t = (key) => i18n.t(key);
  const location = booking.property_id?.location;
  if (booking.status === 'pending_approval') {
    return `<p class="booking-location-pending field-hint">${t('bookingCard.addressAfterApproval')}</p>`;
  }
  if (booking.status !== 'approved' || !(location?.address || isPoint(location?.geo))) return '';
  const url = isPoint(location.geo) ? directionsUrl(location.geo) : '';
  const external = url.startsWith('http');
  return `
    <div class="booking-location">
      ${location.address ? `<p><strong>${t('bookingCard.address')}:</strong> ${escapeHtml(location.address)}</p>` : ''}
      ${url ? `<a href="${escapeHtml(url)}" class="btn btn-outline btn-sm"${external ? ' target="_blank" rel="noopener"' : ''}>${t('bookingCard.directions')}</a>` : ''}
    </div>
  `;
};

const BookingCard = {
  render(booking, mode = 'tourist') {
    const t = (key) => i18n.t(key);
    const property = booking.property_id;
    const isAdmin = mode === 'admin';
    const isHost = mode === 'host';
    const statusKey = `bookingCard.status.${booking.status}`;
    const statusLabel = i18n.t(statusKey) === statusKey ? booking.status.replace(/_/g, ' ') : i18n.t(statusKey);

    return `
      <div class="booking-card" data-id="${booking._id}">
        <div class="booking-card-header">
          <h3>${escapeHtml(property?.name || t('bookingCard.property'))}</h3>
          <span class="booking-status ${escapeHtml(booking.status)}">${escapeHtml(statusLabel)}</span>
          <span class="booking-type-badge pre_booking">${t('bookingCard.preBooking')}</span>
        </div>
        <div class="booking-card-body">
          <div class="booking-dates">
            <div class="booking-date">
              <strong>${t('bookingCard.checkIn')}:</strong>
              <span>${formatDate(booking.check_in)}</span>
            </div>
            <div class="booking-date">
              <strong>${t('bookingCard.checkOut')}:</strong>
              <span>${formatDate(booking.check_out)}</span>
            </div>
          </div>
          <div class="booking-info">
            <p><strong>${t('bookingCard.nights')}:</strong> ${booking.num_nights}</p>
            <p><strong>${t('bookingCard.guests')}:</strong> ${booking.num_guests}</p>
            <p><strong>${t('bookingCard.total')}:</strong> ${formatCurrency(booking.total_amount)}</p>
          </div>
          ${booking.tourist_data ? `
            <div class="booking-tourist">
              <p><strong>${t('bookingCard.tourist')}:</strong> ${escapeHtml(booking.tourist_data.name)}</p>
              ${booking.tourist_data.email || booking.tourist_data.phone ? `
                <p><strong>${t('bookingCard.contact')}:</strong> ${escapeHtml(booking.tourist_data.email || booking.tourist_data.phone)}</p>
              ` : `<p class="field-hint">${t('bookingCard.contactAfterApproval')}</p>`}
            </div>
          ` : ''}
          ${isHost ? standingHtml(booking.tourist_standing) : ''}
          ${deadlineHtml(booking, mode)}
          ${isAdmin && hasOpenCase(booking) ? `<p class="booking-deadline"><a href="/admin/cases" data-link>${t('noShow.adminOpen')}</a></p>` : ''}
          ${isAdmin ? '' : cancelledByOwnerHtml(booking, isHost ? 'owner' : 'client')}
        </div>
        ${isAdmin ? `
          <div class="booking-card-actions">
            ${booking.status === 'pending_approval' ? `
              <button data-action="approveBooking" data-arg="${booking._id}" class="btn btn-success btn-sm">${t('admin.approveBtn')}</button>
              <button data-action="rejectBooking" data-arg="${booking._id}" class="btn btn-danger btn-sm">${t('admin.rejectBtn')}</button>
            ` : ''}
            ${booking.status === 'approved' ? `
              ${hasOpenCase(booking) ? '' : `<button data-action="completeBooking" data-arg="${booking._id}" class="btn btn-primary btn-sm">${t('bookingCard.markComplete')}</button>`}
              <button data-action="notifyHostWhatsApp" data-arg="${booking._id}" class="btn btn-outline btn-sm">${t('bookingCard.whatsappHost')}</button>
            ` : ''}
          </div>
          <div class="tourist-contact-actions">
            <span class="contact-actions-label">${t('bookingCard.notifyTourist')}:</span>
            <select id="tourist-msg-type-${booking._id}" class="tourist-msg-select">
              <option value="booking_received">${t('bookingCard.msgBookingReceived')}</option>
              <option value="booking_complete">${t('bookingCard.msgBookingComplete')}</option>
            </select>
            <button data-action="notifyTouristWhatsApp" data-arg="${booking._id}" class="btn btn-outline btn-sm">${t('bookingCard.whatsappTourist')}</button>
            <button data-action="notifyTouristEmail" data-arg="${booking._id}" class="btn btn-outline btn-sm">${t('bookingCard.emailTourist')}</button>
          </div>
        ` : ''}
        ${!isAdmin && !isHost ? exactLocationHtml(booking) : ''}
        ${!isAdmin && !isHost ? offerChangedNoticeHtml(booking) : ''}
        ${!isAdmin && !isHost ? `
          <div class="booking-card-actions">
            <a href="/booking/summary/${booking._id}" data-link class="btn btn-outline btn-sm">${t('bookingCard.viewDetails')}</a>
            ${bookingChatButton('stay', booking, 'client')}
            ${booking.status === 'completed' && !hasOpenCase(booking) ? `
              <a href="/review/new?booking_id=${booking._id}" data-link class="btn btn-primary btn-sm">${t('booking.writeReview')}</a>
            ` : ''}
            ${canComplain(booking) && !booking.offer_changed_at ? `
              <a href="${complaintUrl(booking)}" data-link class="btn btn-outline btn-sm">${t('services.complainBtn')}</a>
            ` : ''}
          </div>
        ` : ''}
        ${isHost && booking.status === 'pending_approval' && !isRequestOverdue(booking) ? `
          <div class="booking-card-actions">
            <button data-action="approveBooking" data-arg="${booking._id}" class="btn btn-success btn-sm">${t('bookingRequest.accept')}</button>
            <button data-action="rejectBooking" data-arg="${booking._id}" class="btn btn-danger btn-sm">${t('bookingRequest.decline')}</button>
          </div>
        ` : ''}
        ${isHost && booking.status === 'approved' && !hasOpenCase(booking) ? `
          <div class="booking-card-actions">
            <button data-action="completeBooking" data-arg="${booking._id}" class="btn btn-primary btn-sm">${t('bookingCard.markComplete')}</button>
          </div>
        ` : ''}
        ${isHost ? `<div class="booking-card-actions">${bookingChatButton('stay', booking, 'owner')}</div>` : ''}
        ${isAdmin ? '' : caseHtml('stay', booking, isHost ? 'owner' : 'client', { late: isHost && isLateCancel(booking) })}
        ${isAdmin ? '' : reportHtml({ service: 'stay', booking: booking._id })}
      </div>
    `;
  },

  renderList(bookings, mode = 'tourist') {
    if (!bookings || bookings.length === 0) {
      return `<p class="no-results">${i18n.t('bookingCard.noBookings')}</p>`;
    }
    return bookings.map(b => this.render(b, mode)).join('');
  }
};

export default BookingCard;
