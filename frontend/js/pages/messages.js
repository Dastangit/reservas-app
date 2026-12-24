import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { formatDateTime } from '../utils/formatters.js';
import { subscribeToPush, syncPushSubscription } from '../utils/push.js';

const REFRESH_MS = 20 * 1000;
const t = (key) => i18n.t(`chat.${key}`);

// Sin conversaciones: el cliente las empieza desde un anuncio, asi que se le lleva a buscar.
const emptyHtml = () => (auth.getRole() === 'tourist'
  ? `<li class="no-results"><p>${t('emptyClient')}</p><a href="/search" data-link class="btn btn-primary">${i18n.t('drawer.searchStays')}</a></li>`
  : `<li class="no-results">${t('empty')}</li>`);

// Con quien es la conversacion, para quien la mira.
export const chatName = (chat) => {
  const owner = chat.owner?.name || t('deletedAccount');
  const client = chat.client?.name || t('deletedAccount');
  if (!chat.my_side) return `${client} · ${owner}`;
  if (chat.my_side === 'client') return owner;
  if (chat.my_side === 'admin') return owner;
  return chat.kind === 'admin' ? t('team') : client;
};

const rowHtml = (chat) => {
  const mine = chat.my_side && chat.last_side === chat.my_side;
  return `
    <li>
      <a href="/messages/${chat._id}" data-link class="chat-row${chat.unread ? ' is-unread' : ''}">
        <span class="chat-avatar" aria-hidden="true">${escapeHtml(chatName(chat).trim().charAt(0).toUpperCase())}</span>
        <span class="chat-row-main">
          <span class="chat-row-top">
            <strong>${escapeHtml(chatName(chat))}</strong>
            <time datetime="${escapeHtml(chat.last_message_at)}">${escapeHtml(formatDateTime(chat.last_message_at))}</time>
          </span>
          ${chat.about ? `<span class="chat-row-about">${escapeHtml(chat.about.title)}</span>` : ''}
          <span class="chat-row-text">${mine ? `${t('you')}: ` : ''}${escapeHtml(chat.last_text)}</span>
        </span>
        ${chat.unread ? `<span class="chat-dot"><span class="visually-hidden">${t('unread')}</span></span>` : ''}
      </a>
    </li>`;
};

const MessagesPage = {
  scope: '',

  render() {
    this.scope = '';
    const role = auth.getRole();
    return `
      <div class="messages-page">
        <div class="container">
          <h1>${t('title')}</h1>
          <div id="chat-push"></div>
          ${role === 'admin' ? `
            <p class="field-hint">${t('adminHint')}</p>
            <div class="dashboard-tabs">
              <button type="button" class="tab-btn active" data-scope="">${t('tabMine')}</button>
              <button type="button" class="tab-btn" data-scope="service">${t('tabService')}</button>
            </div>` : ''}
          ${['host', 'organizer'].includes(role) ? `
            <p><a href="/messages/new" data-link class="btn btn-outline btn-sm">${t('writeTeam')}</a></p>` : ''}
          <ul class="chat-list" id="chat-list"><li class="loading">${i18n.t('common.loading')}</li></ul>
          <button type="button" class="btn btn-outline" id="chat-more" hidden>${t('loadMore')}</button>
        </div>
      </div>`;
  },

  init() {
    const list = document.getElementById('chat-list');
    const more = document.getElementById('chat-more');
    let chats = [];

    const load = async ({ older = false } = {}) => {
      const { scope } = this;
      const params = new URLSearchParams();
      if (scope) params.set('scope', scope);
      if (older && chats.length) params.set('before', chats[chats.length - 1].last_message_at);
      try {
        const { data } = await api.get(`/chats?${params}`);
        if (scope !== this.scope) return;
        chats = older ? [...chats, ...data.chats] : data.chats;
        list.innerHTML = chats.map(rowHtml).join('') || emptyHtml();
        more.hidden = !data.has_more;
        this.paged = older;
      } catch {
        if (!chats.length) list.innerHTML = `<li class="error">${t('errors.load')}</li>`;
      }
    };

    more.addEventListener('click', () => load({ older: true }));
    document.querySelectorAll('.messages-page [data-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.messages-page [data-scope]').forEach((b) => b.classList.toggle('active', b === btn));
        this.scope = btn.dataset.scope;
        chats = [];
        load();
      });
    });

    this.paged = false;
    load();
    this.renderPush();
    // Se detiene solo al salir de la pagina. Con paginas extra abiertas no se
    // refresca, para no devolver la lista al principio.
    const timer = setInterval(() => {
      if (!list.isConnected) clearInterval(timer);
      else if (!document.hidden && !this.paged) load();
    }, REFRESH_MS);
  },

  async renderPush() {
    const box = document.getElementById('chat-push');
    const { subscribed, reason } = await syncPushSubscription();
    if (subscribed || reason === 'unsupported' || !box?.isConnected) return;
    box.innerHTML = `<p class="commission-push">${t('pushPitch')}
      <button type="button" class="btn btn-outline btn-sm" id="chat-push-btn">${i18n.t('commissions.pushBtn')}</button></p>`;
    document.getElementById('chat-push-btn').addEventListener('click', async () => {
      const result = await subscribeToPush();
      box.innerHTML = `<p class="commission-push">${i18n.t(result.ok ? 'commissions.pushOn' : 'commissions.pushFailed')}</p>`;
    });
  },
};

export default MessagesPage;
