// Barra fija abajo con el precio y el boton de reservar, solo cuando la ficha
// va en una columna (el cuadro de reserva queda entonces al final de la pagina).
// Se esconde al llegar a ese cuadro, asi nunca lo tapa ni tapa el pie.
export const bookBarHtml = ({ price, note, action }) => `
  <div class="book-bar" id="book-bar">
    <p class="book-bar-price"><strong>${price}</strong> <span>${note}</span></p>
    ${action}
  </div>`;

export const initBookBar = () => {
  const bar = document.getElementById('book-bar');
  const card = document.querySelector('.property-sidebar .booking-card');
  if (!bar || !card) return;

  // El margen de arriba cuenta como visible tambien lo que ya quedo atras: la
  // barra sigue escondida desde el cuadro hasta el pie, aunque se baje de golpe.
  new IntersectionObserver(([entry]) => {
    bar.classList.toggle('is-hidden', entry.isIntersecting);
  }, { rootMargin: '100000px 0px 0px 0px' }).observe(card);

  document.getElementById('book-bar-btn')?.addEventListener('click', () => {
    card.scrollIntoView({ block: 'start' });
    document.getElementById('check-in')?.focus({ preventScroll: true });
  });
};
