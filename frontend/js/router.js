import i18n from './i18n.js';

class Router {
  constructor() {
    this.routes = [];
    this.currentRoute = null;
    // `beforePop` (Header): devuelve true si atras solo cerro el menu del movil.
    this.beforePop = null;
    window.addEventListener('popstate', () => {
      if (!this.beforePop?.()) this.resolve();
    });
  }

  addRoute(pattern, handler) {
    const paramNames = [];
    let regexStr;

    if (pattern === '*') {
      regexStr = '.*';
    } else {
      regexStr = pattern.replace(/:([^/]+)/g, (_, name) => {
        paramNames.push(name);
        return '([^/]+)';
      });
    }

    this.routes.push({
      pattern,
      regex: new RegExp('^' + regexStr + '$'),
      paramNames,
      handler,
    });
    return this;
  }

  /**
   * Normal in-app navigation. If the current page is a localizable one and the
   * target is too, the current locale prefix is preserved automatically — pages
   * never need to know or care about locale prefixes. Non-localizable pages
   * (dashboards, booking flow, admin, etc.) are never prefixed, matching the
   * existing localStorage-only i18n behavior for the authenticated app.
   */
  navigate(path, options) {
    const currentLocale = i18n.getLocaleFromPath(window.location.pathname);
    const strippedPath = i18n.stripLocaleFromPath(path);
    const finalPath = (currentLocale !== 'en' && i18n.isLocalizablePath(strippedPath))
      ? i18n.localizePath(strippedPath, currentLocale)
      : strippedPath;
    this.navigateRaw(finalPath, options);
  }

  /** Navigates to `path` exactly as given, with no locale auto-prefixing. Used by the language switcher. */
  navigateRaw(path, { replace = false } = {}) {
    // La entrada del menu del movil no debe quedar en el historial: el destino la
    // reemplaza y, si es la pagina actual, basta con quitarla.
    const fromMenu = window.history.state?.menu === true;
    if (fromMenu && path === window.location.pathname + window.location.search) {
      window.history.back();
      return;
    }
    if (replace || fromMenu) window.history.replaceState({}, '', path);
    else window.history.pushState({}, '', path);
    this.resolve();
  }

  resolve(localeLoaded = false) {
    const rawPath = window.location.pathname;
    const locale = i18n.getLocaleFromPath(rawPath);
    const path = i18n.stripLocaleFromPath(rawPath);

    if (!localeLoaded && i18n.isLocalizablePath(path) && i18n.currentLang !== locale) {
      const hasPrefix = locale !== 'en';
      if (!hasPrefix && i18n.prefixedLocales.includes(i18n.currentLang)) {
        // URL sin prefijo pero el usuario eligio es/fr: se mantiene su idioma y
        // se corrige la URL (antes se le forzaba a ingles, p. ej. tras el login).
        window.history.replaceState({}, '', i18n.localizePath(path, i18n.currentLang) + window.location.search + window.location.hash);
      } else if (!i18n.setLang(locale)) {
        // Idioma aun sin descargar: se carga y se vuelve a resolver (si falla,
        // la pagina sale en el idioma actual).
        i18n.loadLang(locale).then(() => {
          i18n.setLang(locale);
          this.resolve(true);
        });
        return;
      }
    }

    for (const route of this.routes) {
      const match = path.match(route.regex);
      if (match) {
        const params = {};
        route.paramNames.forEach((name, i) => {
          params[name] = decodeURIComponent(match[i + 1]);
        });
        this.currentRoute = path;
        route.handler(params);
        return;
      }
    }

    const fallback = this.routes.find(r => r.pattern === '*');
    if (fallback) {
      fallback.handler({});
    }
  }

  init() {
    document.addEventListener('click', (e) => {
      const link = e.target.closest('a[data-link]');
      if (link) {
        e.preventDefault();
        this.navigate(link.getAttribute('href'));
      }
    });

    this.resolve();
  }
}

const router = new Router();
export default router;
