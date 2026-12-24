import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { registerNoteText } from '../components/AccountPanel.js';
import { bookingErrorText } from '../utils/bookingRequest.js';
import { passwordToggleButton } from '../utils/passwordToggle.js';
import { contactFieldsHtml, initContactFields, readContactFields } from '../utils/contactPhone.js';

const RegisterPage = {
  meta() {
    return { title: i18n.t('seo.register.title'), description: i18n.t('seo.register.description') };
  },

  render() {
    const t = (key) => i18n.t(key);
    const params = new URLSearchParams(window.location.search);
    const defaultRole = params.get('role') || 'tourist';

    return `
      <div class="auth-page">
        <div class="auth-container">
          <div class="auth-card">
            <h1>${t('auth.registerTitle')}</h1>
            <p class="auth-subtitle">${t('auth.registerSubtitle')}</p>

            <form id="register-form">
              <div class="form-group">
                <label for="name">${t('auth.name')}</label>
                <input type="text" id="name" required placeholder="${t('auth.namePlaceholder')}">
              </div>

              <div class="form-group">
                <label for="email">${t('auth.emailOptional')}</label>
                <input type="email" id="email" autocomplete="email" placeholder="${t('auth.emailPlaceholder')}">
                <small class="field-hint">${t('auth.emailOptionalHint')}</small>
              </div>

              <div class="form-group">
                <label for="password">${t('auth.password')}</label>
                <div class="password-field-wrapper">
                  <input type="password" id="password" required placeholder="${t('auth.passwordMinPlaceholder')}" minlength="8">
                  ${passwordToggleButton('password')}
                </div>
              </div>

              <div class="form-group">
                <label for="role">${t('auth.role')}</label>
                <select id="role">
                  <option value="tourist" ${defaultRole === 'tourist' ? 'selected' : ''}>${t('auth.bookAccommodations')}</option>
                  <option value="host" ${defaultRole === 'host' ? 'selected' : ''}>${t('auth.listProperty')}</option>
                  <option value="organizer" ${defaultRole === 'organizer' ? 'selected' : ''}>${t('auth.organizeExcursions')}</option>
                </select>
              </div>

              ${contactFieldsHtml()}

              <p class="field-hint" id="register-note" aria-live="polite">${registerNoteText(defaultRole)}</p>

              <div id="error-message" class="error-message" style="display:none;"></div>

              <button type="submit" class="btn btn-primary btn-block">${t('auth.registerTitle')}</button>
            </form>

            <div class="auth-links">
              <p>${t('auth.hasAccount')} <a href="/login" data-link>${t('common.login')}</a></p>
            </div>
          </div>
        </div>
      </div>
    `;
  },

  init() {
    const form = document.getElementById('register-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        await this.handleRegister();
      });
    }
    const roleSelect = document.getElementById('role');
    initContactFields(() => roleSelect?.value, roleSelect);
    roleSelect?.addEventListener('change', () => {
      document.getElementById('register-note').textContent = registerNoteText(roleSelect.value);
    });
  },

  async handleRegister() {
    const name = document.getElementById('name')?.value;
    const email = document.getElementById('email')?.value;
    const password = document.getElementById('password')?.value;
    const role = document.getElementById('role')?.value;
    const errorEl = document.getElementById('error-message');

    const contact = readContactFields();
    if (contact.error) {
      errorEl.textContent = contact.error;
      errorEl.style.display = 'block';
      document.getElementById(contact.field)?.focus();
      return;
    }
    const { phone } = contact.data;

    try {
      const response = await api.post('/auth/register', {
        name,
        email,
        password,
        ...contact.data,
        role,
        lang: i18n.currentLang,
      });

      // Hosts y organizadores quedan pendientes de aprobacion: sin sesion todavia.
      if (response.success && response.data.pending_approval) {
        const form = document.getElementById('register-form');
        if (form) {
          form.innerHTML = '';
          const msg = document.createElement('p');
          msg.className = 'success-message';
          msg.textContent = i18n.t('auth.pendingApprovalRegistered');
          form.appendChild(msg);
        }
        return;
      }

      if (response.success) {
        auth.setAuth(response.data.token, response.data.refresh_token, {
          id: response.data.user_id,
          role: response.data.role,
          name,
          phone,
          tourist_onboarding: response.data.tourist_onboarding,
        });

        window.location.href = '/dashboard';
      }
    } catch (error) {
      errorEl.textContent = bookingErrorText(error) || i18n.t('auth.registrationFailed');
      errorEl.style.display = 'block';
    }
  }
};

export default RegisterPage;
