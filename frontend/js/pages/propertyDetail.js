import api from '../api.js';
import { formatCurrency, formatDate, localDateISO, addDaysISO } from '../utils/formatters.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { paymentMethodsHtml } from '../utils/paymentMethods.js';
import { formatPlace } from '../utils/places.js';
import { propertyTypeLabel } from '../utils/propertyTypes.js';
import { servicesDetailHtml } from '../utils/propertyServices.js';
import { isPoint, showAreaMap } from '../utils/map.js';
import { nearPlacesButtonHtml, nearPlacesListHtml, bindNearPlaces } from '../utils/nearPlaces.js';
import { paymentSplitHtml } from '../utils/paymentSplit.js';
import { galleryImgAttrs, galleryAlt } from '../utils/images.js';
import { listingChatButton } from '../utils/chat.js';
import { loadReviews } from '../utils/reviews.js';
import { bookBarHtml, initBookBar } from '../utils/bookBar.js';
import { showAlert } from '../utils/dialog.js';

const PropertyDetailPage = {
  property: null,

  meta() {
    if (!this.property) return {};
    const p = this.property;
    const city = p.location?.city || '';
    const title = city ? `${p.name} – ${city}` : p.name;
    const description = p.description
      ? (p.description.length > 157 ? p.description.slice(0, 157).trim() + '…' : p.description)
      : undefined;
    return { title, description, schema: this.buildSchema() };
  },

  buildSchema() {
    const p = this.property;
    if (!p) return undefined;
    // Lo incluido cuenta como "si" y lo no disponible como "no"; lo que se
    // cobra aparte no se declara (seria ambiguo para un buscador).
    const feature = (name, value) => ({ '@type': 'LocationFeatureSpecification', name, value });
    const amenityFeature = [
      ...(p.services?.items || []).filter((i) => i.status !== 'extra_cost')
        .map((i) => feature(i18n.t(`services.items.${i.key}`), i.status === 'included')),
      ...(p.services?.air_conditioning ? [feature(i18n.t('services.items.air_conditioning'), p.services.air_conditioning.available)] : []),
      ...(p.amenities || []).map((a) => feature(a, true)),
    ];
    const schema = {
      '@context': 'https://schema.org',
      '@type': 'LodgingBusiness',
      name: p.name,
      description: p.description,
      image: (p.images || []).map((img) => img.url),
      address: {
        // Sin la calle: la direccion exacta solo se da con la reserva aprobada.
        '@type': 'PostalAddress',
        addressLocality: p.location?.city,
        addressCountry: p.location?.country,
        addressRegion: p.location?.neighborhood,
      },
      priceRange: `${p.price_per_night} ${p.currency}`,
      amenityFeature,
      numberOfRooms: p.bedrooms,
      additionalProperty: [
        { '@type': 'PropertyValue', name: 'maxGuests', value: p.max_guests },
        { '@type': 'PropertyValue', name: 'bathrooms', value: p.bathrooms },
      ],
      makesOffer: {
        '@type': 'Offer',
        price: p.price_per_night,
        priceCurrency: p.currency,
        availability: 'https://schema.org/InStock',
        url: window.location.href,
      },
    };
    if (p.rating) {
      schema.aggregateRating = {
        '@type': 'AggregateRating',
        ratingValue: p.rating,
        reviewCount: p.reviews_count || 0,
      };
    }
    return schema;
  },


  async render() {
    const t = (key) => i18n.t(key);
    const id = this._params?.id || window.location.pathname.split('/').pop();

    try {
      const response = await api.get(`/properties/${id}`);
      this.property = response.data?.property;
    } catch (error) {
      return `<div class="container"><p class="error">${t('property.notFound')}</p></div>`;
    }

    if (!this.property) {
      return `<div class="container"><p class="error">${t('property.notFound')}</p></div>`;
    }

    const p = this.property;
    const primaryImage = p.images?.find(img => img.is_primary) || p.images?.[0];

    return `
      <div class="property-detail">
        <div class="container">
          <div class="property-gallery${(p.images?.length || 0) <= 1 ? ' property-gallery--single' : ''}">
            ${p.images?.map((img, i) => `
              <img ${galleryImgAttrs(img.url, p.images.length === 1 ? 'single' : (i === 0 ? 'main' : 'thumb'))} alt="${escapeHtml(galleryAlt(img, p.name, i, p.images.length, t))}" class="${i === 0 ? 'main' : 'thumb'}" loading="${i === 0 ? 'eager' : 'lazy'}">
            `).join('') || `<img src="/assets/placeholder.svg" alt="${escapeHtml(p.name)}">`}
          </div>
          
          <div class="property-info">
            <div class="property-main">
              <h1>${escapeHtml(p.name)}</h1>
              <p class="property-location">${escapeHtml([p.location?.neighborhood, formatPlace(p.location)].filter(Boolean).join(', '))}</p>
              
              <div class="property-meta">
                <span>${escapeHtml(propertyTypeLabel(p.type))}</span>
                <span>${t('property.max')} ${p.max_guests} ${t('property.guests')}</span>
                <span>${p.bedrooms || 1} ${t('property.bedrooms')}</span>
                <span>${p.bathrooms || 1} ${t('property.bathrooms')}</span>
              </div>
              
              <div class="property-description">
                <h2>${t('property.description')}</h2>
                <p>${escapeHtml(p.description)}</p>
              </div>
              
              ${paymentMethodsHtml(p.payment_methods) ? `
                <div class="property-amenities">
                  <h2>${t('paymentMethods.title')}</h2>
                  <p class="field-hint">${t('paymentMethods.stayHint')}</p>
                  ${paymentMethodsHtml(p.payment_methods)}
                </div>` : ''}

              <div class="property-amenities property-offer">
                <h2>${t('services.detailTitle')}</h2>
                ${servicesDetailHtml(p.services, p.amenities) || `<p>${t('property.noAmenities')}</p>`}
                ${p.services?.items?.length ? `<p class="field-hint">${t('services.detailHint')}</p>` : ''}
              </div>
              
              <div class="property-area">
                <h2>${t('property.whereTitle')}</h2>
                <p>${escapeHtml([p.location?.neighborhood, formatPlace(p.location)].filter(Boolean).join(', '))}</p>
                ${isPoint(p.location?.approx) ? `
                  <div class="area-actions">
                    <button type="button" class="btn btn-outline btn-sm" id="show-area-map">${t('property.showAreaMap')}</button>
                    ${p.status === 'active' ? nearPlacesButtonHtml() : ''}
                  </div>
                  <div class="area-map" id="area-map" hidden role="img" aria-label="${t('property.areaMapLabel')}"></div>
                  ${p.status === 'active' ? nearPlacesListHtml() : ''}
                ` : ''}
                <p class="field-hint">${t('property.exactAddressNotice')}</p>
              </div>

              <div class="property-reviews">
                <h2>${t('property.reviews')}</h2>
                <div id="listing-reviews"></div>
              </div>
            </div>
            
            <div class="property-sidebar">
              <div class="booking-card">
                <div class="price">
                  <span class="amount">${formatCurrency(p.price_per_night)}</span>
                  <span class="period">${t('property.perNight')}</span>
                </div>
                
                <form id="booking-form">
                  <div class="form-row date-range-row">
                    <div class="form-group">
                      <label for="check-in">${t('booking.checkIn')}</label>
                      <input type="date" id="check-in" required>
                    </div>
                    <div class="form-group">
                      <label for="check-out">${t('booking.checkOut')}</label>
                      <input type="date" id="check-out" required>
                    </div>
                  </div>
                  <div class="form-group">
                    <label for="num-guests">${t('booking.guests')}</label>
                    <input type="number" id="num-guests" min="1" max="${p.max_guests}" value="1" required>
                  </div>
                  
                  <div class="booking-summary" id="booking-summary" style="display:none;">
                    ${paymentSplitHtml()}
                  </div>
                  
                  <button type="submit" class="btn btn-cta btn-block" id="book-btn">
                    ${auth.isLoggedIn() ? t('property.reserveNow') : t('property.loginToBook')}
                  </button>
                </form>
                
                ${p.status === 'active' ? listingChatButton('stay', p._id) : ''}
                <a class="booking-help" href="mailto:${escapeHtml(window.APP_CONFIG?.admin_email || 'elysio.support@gmail.com')}">${t('property.questionsContact')}</a>
                ${p.host_id?.name ? `
                <div class="booking-host">
                  <span class="booking-host-avatar" aria-hidden="true">${escapeHtml(p.host_id.name.trim().charAt(0).toUpperCase())}</span>
                  <span>${t('property.hostLabel')}<br><strong>${escapeHtml(p.host_id.name)}</strong></span>
                </div>` : ''}
              </div>
            </div>
          </div>
        </div>
        ${bookBarHtml({
    price: formatCurrency(p.price_per_night),
    note: t('property.perNight'),
    action: `<button type="button" class="btn btn-cta" id="book-bar-btn">${t('property.book')}</button>`,
  })}
      </div>
    `;
  },

  init() {
    if (!this.property) return;
    initBookBar();
    loadReviews(document.getElementById('listing-reviews'), `/reviews/property/${this.property._id}`);

    // El mapa solo se descarga si el turista lo pide (ahorra datos en el movil).
    let mapPromise = null;
    const openMap = () => {
      if (!mapPromise) {
        const container = document.getElementById('area-map');
        document.getElementById('show-area-map')?.remove();
        container.hidden = false;
        mapPromise = showAreaMap(container, this.property.location.approx);
        mapPromise.catch(() => {
          container.outerHTML = `<p class="error">${i18n.t('locationPicker.mapFailed')}</p>`;
        });
      }
      return mapPromise;
    };
    document.getElementById('show-area-map')?.addEventListener('click', () => openMap().catch(() => {}));
    // Los lugares de interes, igual: solo si los pide.
    bindNearPlaces({ query: `property=${encodeURIComponent(this.property._id)}`, openMap });

    const form = document.getElementById('booking-form');
    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        this.handleBooking();
      });

      const checkIn = document.getElementById('check-in');
      const checkOut = document.getElementById('check-out');

      if (checkIn && checkOut) {
        // No dejar elegir fechas pasadas, y el check-out nunca puede ser
        // antes (ni el mismo día) que el check-in elegido.
        const todayISO = localDateISO();
        checkIn.min = todayISO;
        checkOut.min = todayISO;

        checkIn.addEventListener('change', () => {
          if (checkIn.value) {
            checkOut.min = addDaysISO(checkIn.value, 1);

            if (checkOut.value && checkOut.value <= checkIn.value) {
              checkOut.value = checkOut.min;
            }
          }
          this.updateSummary();
        });
        checkOut.addEventListener('change', () => this.updateSummary());
      }
    }
  },

  updateSummary() {
    const checkIn = new Date(document.getElementById('check-in')?.value);
    const checkOut = new Date(document.getElementById('check-out')?.value);
    const summary = document.getElementById('booking-summary');

    if (checkIn && checkOut && checkIn < checkOut) {
      const nights = Math.ceil((checkOut - checkIn) / (1000 * 60 * 60 * 24));
      const total = nights * this.property.price_per_night;

      document.getElementById('stay-detail').textContent = `${nights} × ${formatCurrency(this.property.price_per_night)}`;
      document.getElementById('total-amount').textContent = formatCurrency(total);
      summary.style.display = 'block';
    } else {
      summary.style.display = 'none';
    }
  },

  handleBooking() {
    if (!auth.isLoggedIn()) {
      window.location.href = `/login?redirect=/property/${this.property._id}`;
      return;
    }

    const checkIn = document.getElementById('check-in')?.value;
    const checkOut = document.getElementById('check-out')?.value;
    const numGuests = document.getElementById('num-guests')?.value;

    if (!checkIn || !checkOut) {
      showAlert(i18n.t('booking.selectDates'));
      return;
    }

    window.location.href = `/booking/${this.property._id}?check_in=${checkIn}&check_out=${checkOut}&num_guests=${numGuests}`;
  }
};

export default PropertyDetailPage;
