import api from '../api.js';
import i18n from '../i18n.js';
import auth from '../auth.js';

// Destino del enlace del correo de confirmacion. Funciona sin sesion.
const VerifyEmailPage = {
  render() {
    const [href, label] = auth.isLoggedIn()
      ? ['/profile', 'auth.verifyEmailAccount']
      : ['/login', 'auth.backToLogin'];
    return `
      <div class="auth-page">
        <div class="auth-container">
          <div class="auth-card">
            <h1>${i18n.t('auth.verifyEmailTitle')}</h1>
            <p class="auth-subtitle" id="verify-status" role="status">${i18n.t('auth.verifyEmailChecking')}</p>
            <div class="auth-links">
              <p><a href="${href}" data-link>${i18n.t(label)}</a></p>
            </div>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    const token = new URLSearchParams(window.location.search).get('token');
    let key = 'auth.verifyEmailInvalid';
    if (token) {
      try {
        await api.post('/auth/verify-email', { token });
        key = 'auth.verifyEmailDone';
      } catch (error) {
        if (error.code !== 'link_invalid') key = 'auth.verifyEmailError';
      }
    }
    const status = document.getElementById('verify-status');
    if (status) status.textContent = i18n.t(key);
  },
};

export default VerifyEmailPage;
