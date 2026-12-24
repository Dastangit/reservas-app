import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { icon } from '../utils/icons.js';
import { phoneRequiredPath } from '../utils/contactPhone.js';

const HOME_BY_ROLE = {
  admin: '/admin/dashboard', host: '/host/dashboard', organizer: '/organizer/dashboard', tourist: '/',
};

export const homePath = (role) => HOME_BY_ROLE[role] || '/';

const LoginPage = {
  meta() {
    return { title: i18n.t('seo.login.title'), description: i18n.t('seo.login.description') };
  },

  pendingToken: null,

  render() {
    const t = (key) => i18n.t(key);
    return `
      <div class="auth-page">
        <div class="auth-container">
          <div class="auth-card">
            <h1>${t('auth.loginTitle')}</h1>
            <p class="auth-subtitle">${t('auth.loginSubtitle')}</p>
            
            <form id="login-form">
              <div class="form-group">
                <label for="email">${t('auth.loginId')}</label>
                <input type="text" id="email" required autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="${t('auth.loginIdPlaceholder')}">
                <small class="field-hint">${t('auth.loginIdHint')}</small>
              </div>
              
              <div class="form-group">
                <label for="password">${t('auth.password')}</label>
                <div class="password-field">
                  <input type="password" id="password" required placeholder="${t('auth.passwordPlaceholder')}">
                  <button type="button" class="password-toggle-btn" data-action="togglePasswordVisibility" data-arg="password" aria-label="${t('auth.showPassword')}">${icon('eye')}</button>
                </div>
              </div>

              <p style="text-align:right;margin-bottom:15px;"><a href="/forgot-password" data-link style="font-size:var(--fs-sm);">${t('auth.forgotPassword')}</a></p>
              
              <div id="error-message" class="error-message" style="display:none;"></div>
              
              <button type="submit" class="btn btn-primary btn-block">${t('auth.loginTitle')}</button>
            </form>

            <form id="twofa-form" style="display:none;">
              <p>${t('auth.twoFactorPrompt')}</p>
              <div class="form-group">
                <label for="twofa-code">${t('auth.code')}</label>
                <input type="text" id="twofa-code" required placeholder="123456" autocomplete="one-time-code">
              </div>
              <div id="twofa-error-message" class="error-message" style="display:none;"></div>
              <button type="submit" class="btn btn-primary btn-block">${t('auth.verify')}</button>
            </form>
            
            <div class="auth-links">
              <p>${t('auth.noAccount')} <a href="/register" data-link>${t('common.register')}</a></p>
            </div>
          </div>
        </div>
      </div>
    `;
  },

  init() {
    const form = document.getElementById('login-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        await this.handleLogin();
      });
    }

    const twofaForm = document.getElementById('twofa-form');
    if (twofaForm) {
      twofaForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        await this.handleTwoFactor();
      });
    }
  },

  completeLogin(data) {
    auth.setAuth(data.token, data.refresh_token, {
      id: data.user_id,
      role: data.role,
      name: data.name,
      tourist_onboarding: data.tourist_onboarding,
    });

    const params = new URLSearchParams(window.location.search);
    // Solo rutas internas (/algo). Evita open redirect (//evil.com) y javascript: URLs.
    const rawRedirect = params.get('redirect') || homePath(data.role);
    const redirect = /^\/(?!\/)[^\\\s]*$/.test(rawRedirect) ? rawRedirect : '/';
    // Cuentas creadas antes de que el telefono (o el WhatsApp de anfitriones y
    // organizadores) fuera obligatorio: primero lo agregan.
    // replace: atras no debe volver al formulario de acceso.
    window.location.replace(data.phone_missing || data.whatsapp_missing ? phoneRequiredPath(data.role) : redirect);
  },

  async handleLogin() {
    const email = document.getElementById('email')?.value;
    const password = document.getElementById('password')?.value;
    const errorEl = document.getElementById('error-message');

    try {
      const response = await api.post('/auth/login', { email, password });

      if (response.success && response.data.requires_2fa) {
        this.pendingToken = response.data.pending_token;
        document.getElementById('login-form').style.display = 'none';
        document.getElementById('twofa-form').style.display = 'block';
        document.getElementById('twofa-code')?.focus();
        return;
      }

      if (response.success) {
        this.completeLogin(response.data);
      }
    } catch (error) {
      errorEl.textContent = error.code === 'pending_approval'
        ? i18n.t('auth.accountPendingApproval')
        : error.message || i18n.t('auth.loginFailed');
      errorEl.style.display = 'block';
    }
  },

  async handleTwoFactor() {
    const code = document.getElementById('twofa-code')?.value?.trim();
    const errorEl = document.getElementById('twofa-error-message');

    try {
      const response = await api.post('/auth/verify-2fa', {
        pending_token: this.pendingToken,
        code,
      });

      if (response.success) {
        this.completeLogin(response.data);
      }
    } catch (error) {
      errorEl.textContent = error.message || i18n.t('auth.invalidCode');
      errorEl.style.display = 'block';
    }
  }
};

export default LoginPage;
