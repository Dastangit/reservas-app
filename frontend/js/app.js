import { icon } from './utils/icons.js';
import Header from './components/Header.js';
import Footer from './components/Footer.js';
import auth from './auth.js';
import router from './router.js';
import i18n from './i18n.js';

import LandingPage from './pages/landing.js';
import LoginPage, { homePath } from './pages/login.js';
import RegisterPage from './pages/register.js';
import SearchPage from './pages/search.js';
import PropertyDetailPage from './pages/propertyDetail.js';
import BookingFormPage from './pages/bookingForm.js';
import BookingConfirmationPage from './pages/bookingConfirmation.js';
import BookingSummaryPage from './pages/bookingSummary.js';
import DashboardTouristPage from './pages/dashboardTourist.js';
import ReviewFormPage from './pages/reviewForm.js';
import ReviewsPage from './pages/reviews.js';
import AdminReviewsPage from './pages/adminReviews.js';
import FeedbackFormPage from './pages/feedbackForm.js';
import ProfilePage from './pages/profile.js';
import HostDashboardPage from './pages/hostDashboard.js';
import PublishPropertyPage from './pages/publishProperty.js';
import ManagePropertiesPage from './pages/manageProperties.js';
import CalendarAvailabilityPage from './pages/calendarAvailability.js';
import HostReservationsPage from './pages/hostReservations.js';
import HostEarningsPage from './pages/hostEarnings.js';
import HostProfilePage from './pages/hostProfile.js';
import AdminDashboardPage from './pages/adminDashboard.js';
import AdminBookingsPage from './pages/adminBookings.js';
import AdminPropertiesPage from './pages/adminProperties.js';
import AdminFeedbackPage from './pages/adminFeedback.js';
import AdminUsersPage from './pages/adminUsers.js';
import AdminSettingsPage from './pages/adminSettings.js';
import AdminReportsPage from './pages/adminReports.js';
import AdminAvailabilityPage from './pages/adminAvailability.js';
import AdminCasesPage from './pages/adminCases.js';
import AdminCommissionsPage from './pages/adminCommissions.js';
import OwnerCommissionsPage from './pages/ownerCommissions.js';
import AdminPasswordResetsPage from './pages/adminPasswordResets.js';
import AdminAuditLogPage from './pages/adminAuditLog.js';
import AdminPlacesPage from './pages/adminPlaces.js';
import AdminHeroPhotosPage from './pages/adminHeroPhotos.js';
import ExperiencesPage from './pages/experiences.js';
import ExperienceDetailPage from './pages/experienceDetail.js';
import ExperienceBookingPage from './pages/experienceBooking.js';
import ExperienceBookingConfirmationPage from './pages/experienceBookingConfirmation.js';
import ExperienceMyBookingsPage from './pages/experienceMyBookings.js';
import ExperienceWaitlistJoinPage from './pages/experienceWaitlistJoin.js';
import ExperienceWaitlistClaimPage from './pages/experienceWaitlistClaim.js';
import OrganizerDashboardPage from './pages/organizerDashboard.js';
import OrganizerExperiencesPage from './pages/organizerExperiences.js';
import CreateExperiencePage from './pages/createExperience.js';
import CreateRecurrencePage from './pages/createRecurrence.js';
import OrganizerRecurrencesPage from './pages/organizerRecurrences.js';
import OrganizerBookingsPage from './pages/organizerBookings.js';
import AdminExperiencesPage from './pages/adminExperiences.js';
import AdminOrganizersPage from './pages/adminOrganizers.js';
import AdminExperienceBookingsPage from './pages/adminExperienceBookings.js';
import ForgotPasswordPage from './pages/forgotPassword.js';
import ResetPasswordPage from './pages/resetPassword.js';
import VerifyEmailPage from './pages/verifyEmail.js';
import EditPropertyPage from './pages/editProperty.js';
import HowItWorksPage from './pages/howItWorks.js';
import TermsPage from './pages/terms.js';
import PrivacyPage from './pages/privacy.js';
import FAQPage from './pages/faq.js';
import { initPwaInstall, updateInstallBanner } from './utils/pwaInstall.js';
import MessagesPage from './pages/messages.js';
import ChatPage from './pages/chat.js';
import { pausePush } from './utils/push.js';
import seo from './utils/seo.js';

async function renderPage(page) {
  const app = document.getElementById('app');
  if (!app) return;

  window.scrollTo(0, 0);
  updateInstallBanner();

  const html = typeof page.render === 'function'
    ? await page.render()
    : '';

  app.innerHTML = html;
  Header.init();
  Footer.init();

  if (typeof page.meta === 'function') {
    seo.set(page.meta());
  } else {
    seo.reset();
  }

  if (typeof page.init === 'function') {
    page.init();
  }

  // Enlaces a una seccion (/terms#reviews).
  if (window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
}

function guard(allowedRoles) {
  if (!auth.isLoggedIn()) {
    router.navigate('/login?redirect=' + encodeURIComponent(window.location.pathname + window.location.search), { replace: true });
    return false;
  }
  if (allowedRoles && !allowedRoles.includes(auth.getRole())) {
    router.navigate('/', { replace: true });
    return false;
  }
  return true;
}

// Entrar y registrarse son solo para quien no tiene sesion (por ejemplo, al
// volver atras despues de registrarse): con sesion, se va a su inicio.
function guestHandler(page) {
  const show = routeHandler(page);
  return (params) => (auth.isLoggedIn()
    ? router.navigate(homePath(auth.getRole()), { replace: true })
    : show(params));
}

function routeHandler(page) {
  return async (params) => {
    page._params = params;
    await renderPage(page);
  };
}

const i18nReady = i18n.init();

i18nReady.then(() => {

router
  .addRoute('/', routeHandler(LandingPage))
  .addRoute('/login', guestHandler(LoginPage))
  .addRoute('/register', guestHandler(RegisterPage))
  .addRoute('/forgot-password', routeHandler(ForgotPasswordPage))
  .addRoute('/reset-password', routeHandler(ResetPasswordPage))
  .addRoute('/verify-email', routeHandler(VerifyEmailPage))
  .addRoute('/search', routeHandler(SearchPage))
  .addRoute('/property/:id', routeHandler(PropertyDetailPage))
  .addRoute('/booking/:propertyId', async (params) => {
    if (!guard(['tourist'])) return;
    BookingFormPage._params = params;
    await renderPage(BookingFormPage);
  })
  .addRoute('/booking/confirmation/:bookingId', async (params) => {
    if (!guard(['tourist'])) return;
    BookingConfirmationPage._params = params;
    await renderPage(BookingConfirmationPage);
  })
  .addRoute('/booking/summary/:id', async (params) => {
    if (!guard(['tourist'])) return;
    BookingSummaryPage._params = params;
    await renderPage(BookingSummaryPage);
  })
  .addRoute('/dashboard', async (params) => {
    if (!guard(['tourist'])) return;
    DashboardTouristPage._params = params;
    await renderPage(DashboardTouristPage);
  })
  .addRoute('/review/new', async (params) => {
    if (!guard(['tourist', 'host', 'organizer'])) return;
    ReviewFormPage._params = params;
    await renderPage(ReviewFormPage);
  })
  .addRoute('/reviews', async (params) => {
    if (!guard(['tourist', 'host', 'organizer'])) return;
    ReviewsPage._params = params;
    await renderPage(ReviewsPage);
  })
  .addRoute('/feedback', async (params) => {
    if (!guard()) return;
    FeedbackFormPage._params = params;
    await renderPage(FeedbackFormPage);
  })
  .addRoute('/profile', async (params) => {
    if (!guard()) return;
    ProfilePage._params = params;
    await renderPage(ProfilePage);
  })
  .addRoute('/messages', async (params) => {
    if (!guard()) return;
    MessagesPage._params = params;
    await renderPage(MessagesPage);
  })
  .addRoute('/messages/new', async (params) => {
    if (!guard()) return;
    ChatPage._params = params;
    await renderPage(ChatPage);
  })
  .addRoute('/messages/:id', async (params) => {
    if (!guard()) return;
    ChatPage._params = params;
    await renderPage(ChatPage);
  })
  .addRoute('/host/dashboard', async (params) => {
    if (!guard(['host'])) return;
    HostDashboardPage._params = params;
    await renderPage(HostDashboardPage);
  })
  .addRoute('/host/properties/new', async (params) => {
    if (!guard(['host'])) return;
    PublishPropertyPage._params = params;
    await renderPage(PublishPropertyPage);
  })
  .addRoute('/host/properties', async (params) => {
    if (!guard(['host'])) return;
    ManagePropertiesPage._params = params;
    await renderPage(ManagePropertiesPage);
  })
  .addRoute('/host/properties/:id/edit', async (params) => {
    if (!guard(['host'])) return;
    EditPropertyPage._params = params;
    await renderPage(EditPropertyPage);
  })
  .addRoute('/host/properties/:id/calendar', async (params) => {
    if (!guard(['host'])) return;
    CalendarAvailabilityPage._params = params;
    await renderPage(CalendarAvailabilityPage);
  })
  .addRoute('/host/bookings', async (params) => {
    if (!guard(['host'])) return;
    HostReservationsPage._params = params;
    await renderPage(HostReservationsPage);
  })
  .addRoute('/host/earnings', async (params) => {
    if (!guard(['host'])) return;
    HostEarningsPage._params = params;
    await renderPage(HostEarningsPage);
  })
  .addRoute('/host/profile', async (params) => {
    if (!guard(['host'])) return;
    HostProfilePage._params = params;
    await renderPage(HostProfilePage);
  })
  .addRoute('/admin/dashboard', async (params) => {
    if (!guard(['admin'])) return;
    AdminDashboardPage._params = params;
    await renderPage(AdminDashboardPage);
  })
  .addRoute('/admin/bookings', async (params) => {
    if (!guard(['admin'])) return;
    AdminBookingsPage._params = params;
    await renderPage(AdminBookingsPage);
  })
  .addRoute('/admin/properties', async (params) => {
    if (!guard(['admin'])) return;
    AdminPropertiesPage._params = params;
    await renderPage(AdminPropertiesPage);
  })
  .addRoute('/admin/feedback', async (params) => {
    if (!guard(['admin'])) return;
    AdminFeedbackPage._params = params;
    await renderPage(AdminFeedbackPage);
  })
  .addRoute('/admin/users', async (params) => {
    if (!guard(['admin'])) return;
    AdminUsersPage._params = params;
    await renderPage(AdminUsersPage);
  })
  .addRoute('/admin/settings', async (params) => {
    if (!guard(['admin'])) return;
    AdminSettingsPage._params = params;
    await renderPage(AdminSettingsPage);
  })
  .addRoute('/admin/reports', async (params) => {
    if (!guard(['admin'])) return;
    AdminReportsPage._params = params;
    await renderPage(AdminReportsPage);
  })
  .addRoute('/admin/availability', async (params) => {
    if (!guard(['admin'])) return;
    AdminAvailabilityPage._params = params;
    await renderPage(AdminAvailabilityPage);
  })
  .addRoute('/admin/cases', async (params) => {
    if (!guard(['admin'])) return;
    AdminCasesPage._params = params;
    await renderPage(AdminCasesPage);
  })
  .addRoute('/admin/reviews', async (params) => {
    if (!guard(['admin'])) return;
    AdminReviewsPage._params = params;
    await renderPage(AdminReviewsPage);
  })
  .addRoute('/admin/commissions', async (params) => {
    if (!guard(['admin'])) return;
    AdminCommissionsPage._params = params;
    await renderPage(AdminCommissionsPage);
  })
  .addRoute('/commissions', async (params) => {
    if (!guard(['host', 'organizer'])) return;
    OwnerCommissionsPage._params = params;
    await renderPage(OwnerCommissionsPage);
  })
  .addRoute('/admin/password-resets', async (params) => {
    if (!guard(['admin'])) return;
    AdminPasswordResetsPage._params = params;
    await renderPage(AdminPasswordResetsPage);
  })
  .addRoute('/admin/audit-log', async (params) => {
    if (!guard(['admin'])) return;
    AdminAuditLogPage._params = params;
    await renderPage(AdminAuditLogPage);
  })
  .addRoute('/admin/places', async (params) => {
    if (!guard(['admin'])) return;
    AdminPlacesPage._params = params;
    await renderPage(AdminPlacesPage);
  })
  .addRoute('/admin/hero-photos', async (params) => {
    if (!guard(['admin'])) return;
    AdminHeroPhotosPage._params = params;
    await renderPage(AdminHeroPhotosPage);
  })
  .addRoute('/experiences', routeHandler(ExperiencesPage))
  .addRoute('/experiences/:id', routeHandler(ExperienceDetailPage))
  .addRoute('/experiences/:id/book', async (params) => {
    if (!guard(['tourist'])) return;
    ExperienceBookingPage._params = params;
    await renderPage(ExperienceBookingPage);
  })
  .addRoute('/experiences/:id/waitlist', async (params) => {
    if (!guard(['tourist'])) return;
    ExperienceWaitlistJoinPage._params = params;
    await renderPage(ExperienceWaitlistJoinPage);
  })
  .addRoute('/experiences/:id/waitlist/:waitlistId/claim', async (params) => {
    if (!guard(['tourist'])) return;
    ExperienceWaitlistClaimPage._params = params;
    await renderPage(ExperienceWaitlistClaimPage);
  })
  .addRoute('/experience-bookings', async (params) => {
    if (!guard(['tourist'])) return;
    ExperienceMyBookingsPage._params = params;
    await renderPage(ExperienceMyBookingsPage);
  })
  .addRoute('/experience-bookings/:bookingId/confirmation', async (params) => {
    if (!guard(['tourist'])) return;
    ExperienceBookingConfirmationPage._params = params;
    await renderPage(ExperienceBookingConfirmationPage);
  })
  .addRoute('/organizer/dashboard', async (params) => {
    if (!guard(['organizer'])) return;
    OrganizerDashboardPage._params = params;
    await renderPage(OrganizerDashboardPage);
  })
  .addRoute('/organizer/experiences', async (params) => {
    if (!guard(['organizer'])) return;
    OrganizerExperiencesPage._params = params;
    await renderPage(OrganizerExperiencesPage);
  })
  .addRoute('/organizer/experiences/new', async (params) => {
    if (!guard(['organizer'])) return;
    CreateExperiencePage._params = params;
    await renderPage(CreateExperiencePage);
  })
  .addRoute('/organizer/experiences/:id/edit', async (params) => {
    if (!guard(['organizer'])) return;
    CreateExperiencePage._params = params;
    await renderPage(CreateExperiencePage);
  })
  .addRoute('/organizer/recurrences', async (params) => {
    if (!guard(['organizer'])) return;
    OrganizerRecurrencesPage._params = params;
    await renderPage(OrganizerRecurrencesPage);
  })
  .addRoute('/organizer/recurrences/new', async (params) => {
    if (!guard(['organizer'])) return;
    CreateRecurrencePage._params = params;
    await renderPage(CreateRecurrencePage);
  })
  .addRoute('/organizer/bookings', async (params) => {
    if (!guard(['organizer'])) return;
    OrganizerBookingsPage._params = params;
    await renderPage(OrganizerBookingsPage);
  })
  .addRoute('/admin/experiences', async (params) => {
    if (!guard(['admin'])) return;
    AdminExperiencesPage._params = params;
    await renderPage(AdminExperiencesPage);
  })
  .addRoute('/admin/organizers', async (params) => {
    if (!guard(['admin'])) return;
    AdminOrganizersPage._params = params;
    await renderPage(AdminOrganizersPage);
  })
  .addRoute('/admin/experience-bookings', async (params) => {
    if (!guard(['admin'])) return;
    AdminExperienceBookingsPage._params = params;
    await renderPage(AdminExperienceBookingsPage);
  })
  .addRoute('/how-it-works', routeHandler(HowItWorksPage))
  .addRoute('/terms', routeHandler(TermsPage))
  .addRoute('/privacy', routeHandler(PrivacyPage))
  .addRoute('/faq', routeHandler(FAQPage))
  .addRoute('*', async () => {
    const app = document.getElementById('app');
    if (app) {
      app.innerHTML = `
        <div class="error" style="padding:80px 20px;text-align:center;">
          <h1 style="font-size:3rem;color:var(--primary);">404</h1>
          <p style="margin:20px 0;color:var(--text-light);">${i18n.t('common.pageNotFound')}</p>
          <a href="/" data-link class="btn btn-primary">${i18n.t('common.goHome')}</a>
        </div>
      `;
    }
    Header.init();
    Footer.init();
    seo.set({ title: i18n.t('common.pageNotFound'), noindex: true });
  })
  .init();

});

// Eventos delegados: los botones declaran data-action="nombreFuncion" (+ data-arg,
// data-arg2...) en vez de onclick="..." en linea. Asi la CSP no necesita
// 'unsafe-inline' para scripts. La funcion se busca en window, recibe los
// argumentos y el evento al final, y `this` es el elemento (como en onclick).
// Se recorren los ancestros para imitar el burbujeo de los onclick en linea.
const runAction = (el, event) => {
  const fn = window[el.dataset.action];
  if (typeof fn !== 'function') {
    console.warn('Accion no definida:', el.dataset.action);
    return;
  }
  const args = [];
  for (let i = 1; ; i += 1) {
    const value = el.dataset[i === 1 ? 'arg' : `arg${i}`];
    if (value === undefined) break;
    args.push(value);
  }
  fn.call(el, ...args, event);
};

document.addEventListener('click', (event) => {
  let el = event.target.closest('[data-action]');
  while (el && !event.cancelBubble) {
    runAction(el, event);
    el = el.parentElement?.closest('[data-action]');
  }
});

document.addEventListener('change', (event) => {
  const el = event.target.closest('[data-change-action]');
  if (!el) return;
  const fn = window[el.dataset.changeAction];
  if (typeof fn === 'function') fn.call(el, el.value, event);
});

window.toggleParentClass = function (className) {
  this.parentElement?.classList.toggle(className);
};

window.historyBack = function () {
  window.history.back();
};

window.rerenderCurrentPage = function () {
  router.resolve();
};

window.logout = async function () {
  // Sin red o sin permiso, se cierra la sesion igual; nunca espera mas de 3 s.
  await Promise.race([pausePush().catch(() => {}), new Promise((resolve) => { setTimeout(resolve, 3000); })]);
  auth.logout();
};

window.togglePasswordVisibility = function (inputId) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const btn = input.parentElement?.querySelector('.password-toggle-btn');
  const isHidden = input.type === 'password';
  input.type = isHidden ? 'text' : 'password';
  if (btn) btn.innerHTML = icon(isHidden ? 'eyeOff' : 'eye');
};

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// El banner espera a los textos; el evento de instalacion se escucha desde ya.
initPwaInstall(i18nReady);
