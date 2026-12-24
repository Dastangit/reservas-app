import i18n from '../i18n.js';
import { icon } from '../utils/icons.js';

// Accesos del panel de cada rol: lo que no cabe en el menu del movil sin que
// la lista se haga larga. Cada enlace es [ruta, icono, clave i18n, contador];
// el contador es una clave de /admin/pending-counts (lo pinta Header.js).
const EARNINGS = ['/host/earnings', 'wallet', 'host.earnings'];
const COMMISSIONS = ['/commissions', 'percent', 'header.myCommissions'];
const REVIEWS = ['/reviews', 'star', 'header.reviews'];

const linksFor = (role) => {
  if (role === 'tourist') return [{ links: [REVIEWS] }];
  if (role === 'host') return [{ links: [REVIEWS, EARNINGS, COMMISSIONS] }];
  if (role === 'organizer') {
    return [{ links: [['/organizer/recurrences', 'repeat', 'header.recurrences'], REVIEWS, COMMISSIONS] }];
  }
  if (role !== 'admin') return [];
  return [
    { title: 'drawer.review', links: [
      ['/admin/cases', 'scale', 'header.cases', 'cases'],
      ['/admin/reviews', 'star', 'header.reviews', 'reviews'],
      ['/admin/commissions', 'percent', 'header.commissions', 'overdue_commissions'],
      ['/admin/password-resets', 'key', 'header.passwordResets', 'password_resets'],
      ['/admin/feedback', 'chat', 'nav.feedback'],
    ] },
    ...(window.APP_CONFIG?.features?.experiences_module ? [{ title: 'header.experiences', links: [
      ['/admin/organizers', 'users', 'header.organizers'],
      ['/admin/experiences', 'compass', 'header.pendingExperiences', 'pending_experiences'],
      ['/admin/experience-bookings', 'calendar', 'header.experienceBookings', 'pending_experience_bookings'],
    ] }] : []),
    { title: 'drawer.system', links: [
      ['/admin/availability', 'calendar', 'header.availability'],
      ['/admin/places', 'pin', 'header.places'],
      ['/admin/hero-photos', 'image', 'header.heroPhotos'],
      ['/admin/reports', 'chart', 'nav.reports'],
      ['/admin/audit-log', 'list', 'header.auditLog'],
      ['/admin/settings', 'settings', 'nav.settings'],
    ] },
  ];
};

const linkHtml = ([href, iconName, label, count]) => `
  <a href="${href}" data-link class="panel-link">
    <span class="drawer-icon">${icon(iconName)}</span>
    <span class="panel-link-label">${i18n.t(label)}</span>
    ${count ? `<span class="drawer-badge" data-count="${count}" hidden></span>` : ''}
  </a>`;

export const panelLinks = (role) => linksFor(role).map(({ title, links }) => `
  ${title ? `<h2 class="panel-links-title">${i18n.t(title)}</h2>` : ''}
  <nav class="panel-links" aria-label="${i18n.t(title || 'header.more')}">${links.map(linkHtml).join('')}</nav>`).join('');
