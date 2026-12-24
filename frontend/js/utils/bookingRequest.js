import i18n from '../i18n.js';
import { escapeHtml } from './escape.js';
import { formatDateTime } from './formatters.js';
import { guestReviewsHtml } from './reviews.js';

// Piezas de una solicitud de reserva: plazo del anfitrion, nivel del cliente y
// textos de error. Las reglas viven en backend/utils/bookingRules.js.

const t = (key) => i18n.t(key);
const DAY_MS = 24 * 60 * 60 * 1000;

// Errores del backend con `code`; sin traduccion, el mensaje tal cual.
const ERROR_CODES = [
  'request_limit', 'accepted_limit', 'tourist_limit', 'debt_suspended',
  'request_expired', 'dates_taken', 'dates_blocked', 'no_spots', 'experience_unavailable',
  'marks_suspended', 'case_window', 'case_not_allowed', 'case_changed', 'case_reviewed', 'appeal_closed',
  'email_unverified', 'email_required', 'email_taken', 'phone_taken', 'email_invalid', 'phone_invalid', 'whatsapp_required',
  'wrong_password', 'email_limit',
  'payment_methods_required', 'payment_method_unavailable', 'payment_other_contact',
];
export const bookingErrorText = (error) => (
  ERROR_CODES.includes(error?.code) ? t(`bookingRequest.error.${error.code}`) : error?.message || ''
);

// Motivos que pone el sistema (en ingles en la base); el resto lo escribe una persona.
const SYSTEM_REASONS = {
  'Another booking was accepted for these dates': 'bookingRequest.reasonDatesTaken',
  'The host blocked these dates': 'bookingRequest.reasonDatesBlocked',
  'The experience is full': 'eventRequest.reasonFull',
};
export const rejectionReasonText = (reason) => (SYSTEM_REASONS[reason] ? t(SYSTEM_REASONS[reason]) : reason || '');

// El plazo ya paso aunque el job (cada 5 min) aun no la haya caducado.
export const isRequestOverdue = (booking) => Boolean(booking.respond_by) && new Date(booking.respond_by) <= new Date();

export const timeLeft = (date) => {
  const minutes = Math.max(1, Math.round((new Date(date) - Date.now()) / 60000));
  return minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
};

const DEADLINE_TEXTS = {
  host: 'bookingRequest.deadlineHost', // tambien el organizador: «Responde antes del…»
  tourist: 'bookingRequest.deadlineTourist',
  eventTourist: 'eventRequest.deadlineTourist',
};
export const deadlineHtml = (booking, mode) => {
  if (booking.status !== 'pending_approval' || !booking.respond_by) return '';
  if (isRequestOverdue(booking)) return `<p class="booking-deadline">${t('bookingRequest.overdue')}</p>`;
  const text = t(DEADLINE_TEXTS[mode] || DEADLINE_TEXTS.tourist)
    .replace('{date}', formatDateTime(booking.respond_by))
    .replace('{left}', timeLeft(booking.respond_by));
  return `<p class="booking-deadline">${escapeHtml(text)}</p>`;
};

// Lo que el anfitrion ve del cliente antes de aceptar.
export const standingHtml = (standing) => {
  if (!standing) return '';
  const facts = [
    `${t('bookingRequest.completedServices')}: ${Number(standing.completed_services) || 0}`,
    `${t('bookingRequest.marks')}: ${(Number(standing.marks) || 0).toLocaleString(i18n.currentLang)}`,
  ];
  if (standing.email_verified) facts.push(t('bookingRequest.emailVerified'));
  return `
    <div class="tourist-standing">
      <span class="status-badge standing-${escapeHtml(standing.level)}">${t(`bookingRequest.level.${standing.level}`)}</span>
      <span>${escapeHtml(facts.join(' · '))}</span>
    </div>${guestReviewsHtml(standing.reviews)}`;
};

// Cerradas sin servicio (pestana «Cerradas»).
export const CLOSED_STATUSES = ['rejected', 'cancelled', 'expired', 'no_show'];

// Un «no vino» sin resolver: la reserva no se completa, cancela ni resena.
export const hasOpenCase = (booking) => ['open', 'disputed'].includes(booking.no_show?.state);

// Mismas condiciones que cancelBooking e isLateCancel en el backend.
export const canCancelBooking = (booking) => booking.status === 'pending_approval'
  || (booking.status === 'approved' && !hasOpenCase(booking) && Date.now() < new Date(booking.check_in).getTime() + DAY_MS);
export const isLateCancel = (booking) => booking.status === 'approved'
  && new Date(booking.check_in).getTime() - Date.now() < DAY_MS;

// Eventos: se cancela gratis hasta que empiezan (cancelExperienceBooking).
export const canCancelEvent = (booking) => booking.status === 'pending_approval'
  || (booking.status === 'approved' && !hasOpenCase(booking) && Date.now() < new Date(booking.experience_id?.date).getTime());
export const isLateEventCancel = (booking) => booking.status === 'approved'
  && new Date(booking.experience_id?.date).getTime() - Date.now() < DAY_MS;
