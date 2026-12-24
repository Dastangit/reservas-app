import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { escapeHtml } from './escape.js';
import { syncPushSubscription } from './push.js';

// Enlaces al chat, textos de error y el contador de no leidos del encabezado.

const REFRESH_MS = 60 * 1000;
const REUSE_MS = 15 * 1000;

let unread = 0;
let loadedAt = 0;
let timer = null;

const paint = () => {
  document.querySelectorAll('[data-chat-unread]').forEach((el) => {
    el.textContent = unread > 99 ? '99+' : unread;
    el.hidden = unread === 0;
  });
  const label = unread
    ? i18n.t('chat.navUnread').replace('{n}', unread)
    : i18n.t('chat.title');
  document.querySelector('.header-messages')?.setAttribute('aria-label', label);
};

export function setUnread(n) {
  unread = Number(n) || 0;
  loadedAt = Date.now();
  paint();
}

async function loadUnread() {
  if (!auth.isLoggedIn() || document.hidden) return;
  loadedAt = Date.now();
  try {
    const response = await api.get('/chats/unread');
    setUnread(response.data?.unread);
  } catch {
    // Sin red: se queda el ultimo numero y se vuelve a intentar despues.
  }
}

// Lo llama Header.init en cada pagina: pinta lo ultimo que se sabe y, si ya es
// viejo, lo vuelve a pedir. El temporizador es uno solo para toda la visita.
export function initUnread() {
  if (!auth.isLoggedIn()) return;
  paint();
  if (Date.now() - loadedAt > REUSE_MS) loadUnread();
  if (timer) return;
  timer = setInterval(loadUnread, REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - loadedAt > REUSE_MS) loadUnread();
  });
  // Al cerrar sesion se borro la suscripcion de este dispositivo: se repone.
  syncPushSubscription();
}

export const newChatUrl = (params) => `/messages/new?${new URLSearchParams(params)}`;

// Reservas desde las que se puede escribir (igual que en backend/utils/chat.js).
const BOOKING_CHAT_STATUSES = ['pending_approval', 'approved', 'completed', 'no_show'];

export const bookingChatButton = (service, booking, side) => {
  if (!BOOKING_CHAT_STATUSES.includes(booking.status)) return '';
  let label = 'writeClient';
  if (side === 'client') label = service === 'event' ? 'writeOrganizer' : 'writeHost';
  return `<a href="${escapeHtml(newChatUrl({ service, booking: booking._id }))}" data-link class="btn btn-outline btn-sm">${i18n.t(`chat.${label}`)}</a>`;
};

// Boton de la ficha: para clientes y para quien aun no entro (va al login).
export const listingChatButton = (service, listingId) => {
  if (auth.isLoggedIn() && auth.getRole() !== 'tourist') return '';
  const url = newChatUrl({ service, listing: listingId });
  const href = auth.isLoggedIn() ? url : `/login?redirect=${encodeURIComponent(url)}`;
  return `<a href="${escapeHtml(href)}" data-link class="btn btn-outline btn-block chat-listing-btn">${i18n.t(service === 'event' ? 'chat.writeOrganizer' : 'chat.writeHost')}</a>
    <p class="field-hint">${i18n.t('chat.listingHint')}</p>`;
};

const ERROR_CODES = ['chat_closed', 'chat_daily_limit', 'chat_too_fast', 'email_unverified', 'report_limit'];
export const chatErrorText = (error) => (ERROR_CODES.includes(error.code)
  ? i18n.t(`chat.errors.${error.code}`) : i18n.t('chat.errors.generic'));
