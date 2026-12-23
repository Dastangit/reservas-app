// Fotos de Cloudinary al tamaño y formato que hacen falta (WebP/AVIF segun el
// navegador, calidad automatica). Una foto subida en PNG de 1 MB baja a ~35 KB.
// Las URL que no son de Cloudinary (placeholder, etc.) se devuelven igual.
import { escapeHtml, safeUrl } from './escape.js';

const CLD_UPLOAD = /^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//;

export function cldUrl(url, width) {
  if (typeof url !== 'string' || !CLD_UPLOAD.test(url)) return url;
  return url.replace('/image/upload/', `/image/upload/c_limit,w_${width}/f_auto,q_auto/`);
}

// Atributos src + srcset + sizes ya escapados para un <img>.
// widths: anchos en px que se ofrecen; el primero que sirva lo elige el navegador.
export function cldImgAttrs(url, widths, sizes) {
  if (typeof url !== 'string' || !CLD_UPLOAD.test(url)) {
    return `src="${safeUrl(url || '/assets/placeholder.svg')}"`;
  }
  const srcset = widths.map((w) => `${cldUrl(url, w)} ${w}w`).join(', ');
  const fallback = cldUrl(url, widths[widths.length - 1]);
  return `src="${escapeHtml(fallback)}" srcset="${escapeHtml(srcset)}" sizes="${escapeHtml(sizes)}"`;
}

// Tarjetas (220 px de alto; ~340-400 px de ancho, todo el ancho en movil).
export const cardImgAttrs = (url) => cldImgAttrs(url, [480, 800], '(max-width: 768px) 100vw, 400px');

// Galeria de una ficha: principal (2/3 del contenedor), miniaturas (1/3) o foto unica.
export const galleryImgAttrs = (url, role) => {
  const sizes = {
    main: '(max-width: 768px) 100vw, 800px',
    thumb: '(max-width: 768px) 100vw, 400px',
    single: '(max-width: 1240px) 100vw, 1200px',
  }[role];
  const widths = role === 'thumb' ? [480, 800] : [640, 1024, 1600];
  return cldImgAttrs(url, widths, sizes);
};

// Texto alternativo de cada foto de una galeria. Los titulos automaticos
// («Photo 1») no describen nada: se usa «nombre – foto 1 de N» en el idioma activo.
export function galleryAlt(img, name, index, total, t) {
  const title = (img?.title || '').trim();
  if (title && !/^photo \d+$/i.test(title)) return title;
  return t('property.photoAlt').replace('{name}', name).replace('{n}', index + 1).replace('{total}', total);
}
