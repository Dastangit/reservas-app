// Interpreta lo que el cliente escribe en «¿A donde vas?»: un pais (en ingles,
// espanol o frances, con o sin tildes), una ciudad o barrio, o «ciudad, pais».
// Un pais filtra solo ese pais; nunca se mezclan paises.
const { COUNTRY_CODES, normalizeCountry } = require('./countries');
const { escapeRegex } = require('./helpers');

const LOCALES = ['en', 'es', 'fr'];
const MAX_TEXT = 100;

// Nombres comunes que Intl.DisplayNames no da (o da de otra forma).
const ALIASES = {
  usa: 'US', eeuu: 'US', 'ee uu': 'US', eua: 'US', 'estados unidos de america': 'US', 'united states of america': 'US',
  uk: 'GB', 'gran bretana': 'GB', 'great britain': 'GB', inglaterra: 'GB', england: 'GB', angleterre: 'GB',
  holanda: 'NL', holland: 'NL', hollande: 'NL',
  'hong kong': 'HK', macao: 'MO', macau: 'MO',
  palestina: 'PS', palestine: 'PS',
  'costa de marfil': 'CI', 'ivory coast': 'CI',
};

// Minusculas, sin tildes ni signos: «Côte d’Ivoire» -> «cote d ivoire».
const fold = (text) => String(text || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const NAME_TO_CODE = new Map(Object.entries(ALIASES));
for (const locale of LOCALES) {
  const names = new Intl.DisplayNames([locale], { type: 'region' });
  for (const code of COUNTRY_CODES) {
    const name = fold(names.of(code));
    if (name && !NAME_TO_CODE.has(name)) NAME_TO_CODE.set(name, code);
  }
}

const countryFromName = (text) => NAME_TO_CODE.get(fold(text)) || '';

// ---- Errores de escritura ----
// Clave de sonido para lo que se escribe de oido (sobre todo en espanol):
// h muda, b/v, s/z/c, k/c/qu, j/g/x, ll/y y letras dobles. «Kuba» = «Cuba»,
// «Kankun» = «Cancún», «Abana» = «Habana».
const soundKey = (text) => fold(text)
  .replace(/qu/g, 'k').replace(/c([ei])/g, 's$1').replace(/c/g, 'k')
  .replace(/g([ei])/g, 'j$1').replace(/x/g, 'j')
  .replace(/z/g, 's').replace(/v/g, 'b').replace(/w/g, 'u')
  .replace(/ll/g, 'y').replace(/y\b/g, 'i')
  .replace(/h/g, '')
  .replace(/([a-z])\1+/g, '$1');

// Distancia de edicion con transposiciones («Habnaa»); corta al pasar de max.
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, before[j - 2] + 1);
      cur[j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    before = prev;
    prev = cur;
  }
  return prev[b.length];
}

// Errores que se aceptan segun lo largo que es lo escrito: en palabras
// cortas solo la clave de sonido exacta («Bali» no se convierte en «Mali»).
const MAX_FUZZY_TEXT = 40;
const allowedErrors = (text) => {
  const n = fold(text).replace(/ /g, '').length;
  if (n <= 4) return 0;
  return n <= 7 ? 1 : 2;
};

// Trozos del candidato que se comparan: el nombre entero y, si lo escrito
// tiene 5 letras o mas, cada grupo de palabras seguidas del mismo tamano
// («habanna» contra «Habana» dentro de «La Habana»).
function piecesOf(candidate, words) {
  const parts = String(candidate).trim().split(/\s+/);
  const pieces = new Set([parts.join(' ')]);
  if (words > 0) {
    for (let i = 0; i + words <= parts.length; i += 1) pieces.add(parts.slice(i, i + words).join(' '));
  }
  return [...pieces];
}

// El trozo de candidato mas parecido a lo escrito: { piece, value, distance }.
// Empate entre trozos distintos = ambiguo (no se corrige).
function closest(text, candidates) {
  const max = allowedErrors(text);
  const folded = fold(text);
  if (!folded || folded.length > MAX_FUZZY_TEXT) return null;
  const sound = soundKey(text);
  const words = folded.replace(/ /g, '').length >= 5 ? folded.split(' ').length : 0;
  let best = null;
  let ambiguous = false;
  for (const { name, value } of candidates) {
    for (const piece of piecesOf(name, words)) {
      const d = Math.min(editDistance(folded, fold(piece), max), editDistance(sound, soundKey(piece), max));
      if (d > max) continue;
      if (!best || d < best.distance) {
        best = { piece, value, distance: d };
        ambiguous = false;
      } else if (d === best.distance && value !== best.value && fold(piece) !== fold(best.piece)) {
        ambiguous = true;
      }
    }
  }
  return best && !ambiguous ? best : null;
}

const COUNTRY_CANDIDATES = [...NAME_TO_CODE].map(([name, value]) => ({ name, value }));

// «Mejico» -> MX, «Kuba» -> CU, «Republica Dominikana» -> DO.
const closestCountry = (text) => closest(text, COUNTRY_CANDIDATES)?.value || '';

// «Habanna» -> «Habana» entre los lugares (ciudades y barrios) con anuncios.
const closestPlace = (text, places) => closest(
  text, [...new Set(places.filter(Boolean))].map((name) => ({ name, value: fold(name) })),
)?.piece || '';

// «Cancun» encuentra «Cancún» y «habana» encuentra «La Habana».
const VARIANTS = { a: 'aàáâãäå', e: 'eèéêë', i: 'iìíîï', o: 'oòóôõöø', u: 'uùúûü', n: 'nñ', c: 'cç', y: 'yýÿ' };
function looseRegex(text) {
  const base = String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
  const pattern = [...base].map((ch) => {
    const v = VARIANTS[ch.toLowerCase()];
    return v ? `[${v}${v.toUpperCase()}]` : escapeRegex(ch);
  }).join('');
  return new RegExp(pattern, 'i');
}

// q (caja de la portada) o city (filtro de la busqueda), mas el pais elegido.
// Devuelve { country, city, conflict }: conflict cuando el pais elegido y el
// escrito no coinciden (p. ej. country=MX y q=Cuba), que no da resultados.
function resolveDestination({ q, city, country } = {}) {
  const chosen = normalizeCountry(country);
  const text = String(q || city || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);

  let written = countryFromName(text);
  let place = written ? '' : text;
  if (!written && text.includes(',')) {
    const cut = text.lastIndexOf(',');
    // Tras la coma el cliente pone un pais: se aceptan errores («Habana, Kuva»).
    const tail = countryFromName(text.slice(cut + 1)) || closestCountry(text.slice(cut + 1));
    if (tail) {
      written = tail;
      place = text.slice(0, cut).trim();
    }
  }

  // Si chocan, se conserva lo escrito: los filtros y la URL lo siguen mostrando.
  const conflict = Boolean(chosen && written && chosen !== written);
  return {
    country: chosen || written,
    city: (conflict ? text : place).replace(/[\s,]+$/, ''),
    conflict,
    // Solo el nombre de un pais, sin pais elegido: puede ser tambien una ciudad.
    cityIfEmpty: written && !place && !chosen && !text.includes(',') ? text : '',
  };
}

// Hay paises que se llaman como ciudades: «Granada» (Grenada en espanol),
// «Guadalupe», «Montserrat», «Santa Lucía». Si el pais no tiene anuncios y
// una ciudad o barrio con ese nombre si, se busca como ciudad.
// hasResults(destination) -> Promise<boolean>, sin filtros de fechas ni precio.
async function preferCityWhenCountryEmpty(destination, hasResults) {
  if (!destination.cityIfEmpty) return destination;
  if (await hasResults(destination)) return destination;
  const asCity = { country: '', city: destination.cityIfEmpty, conflict: false, cityIfEmpty: '' };
  return (await hasResults(asCity)) ? asCity : destination;
}

// Si lo escrito no da resultados, se prueba como pais mal escrito y luego como
// ciudad o barrio mal escrito entre los que tienen anuncios. corrected_from
// guarda lo que escribio el cliente para avisarle de la correccion.
// places(country) -> Promise<string[]> con las ciudades y barrios con anuncios.
async function correctTypos(destination, { hasResults, places }) {
  const typed = destination.city;
  if (destination.conflict || !typed || await hasResults(destination)) return destination;

  const code = destination.country ? '' : closestCountry(typed);
  const asCountry = code ? { country: code, city: '', conflict: false, corrected_from: typed } : null;
  if (asCountry && await hasResults(asCountry)) return asCountry;

  const place = closestPlace(typed, await places(destination.country));
  if (place && fold(place) !== fold(typed)) {
    const asPlace = { country: destination.country, city: place, conflict: false, corrected_from: typed };
    if (await hasResults(asPlace)) return asPlace;
  }
  // Un pais sin anuncios: al menos se muestra que pais se entendio.
  return asCountry || destination;
}

// Todo junto: lo escrito, el pais elegido y los anuncios que existen.
async function findDestination(query, { hasResults, places }) {
  const destination = await preferCityWhenCountryEmpty(resolveDestination(query), hasResults);
  return correctTypos(destination, { hasResults, places });
}

module.exports = {
  findDestination, resolveDestination, preferCityWhenCountryEmpty, correctTypos,
  countryFromName, closestCountry, closestPlace, soundKey, editDistance, looseRegex, fold,
};
