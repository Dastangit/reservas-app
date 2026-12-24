import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import router from '../router.js';
import { reportHtml } from '../components/ReportBox.js';
import { chatErrorText, setUnread } from '../utils/chat.js';
import { escapeHtml } from '../utils/escape.js';
import { formatDateTime } from '../utils/formatters.js';
import { chatName } from './messages.js';

// Se pregunta cada 4 s mientras hay conversacion; si se enfria, cada vez menos
// (ahorra datos). Con la pestana oculta no se pregunta.
const FAST_MS = 4000;
const SLOW_MS = 10000;
const IDLE_MS = 30000;
const pollDelay = (quietMs) => {
  if (quietMs < 2 * 60 * 1000) return FAST_MS;
  return quietMs < 10 * 60 * 1000 ? SLOW_MS : IDLE_MS;
};

const t = (key) => i18n.t(`chat.${key}`);
const newKey = () => (crypto.randomUUID ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''));

const listingUrl = (about) => `/${about.service === 'event' ? 'experiences' : 'property'}/${about.listing_id}`;
const aboutHtml = (about) => (about
  ? `<a href="${escapeHtml(listingUrl(about))}" data-link>${escapeHtml(about.title)}</a>` : '');

const composerHtml = () => `
  <form class="chat-composer" id="chat-composer">
    <label for="chat-text" class="visually-hidden">${t('placeholder')}</label>
    <textarea id="chat-text" rows="2" maxlength="2000" placeholder="${escapeHtml(t('placeholder'))}" required></textarea>
    <button type="submit" class="btn btn-primary">${t('send')}</button>
  </form>
  <p class="error-message" id="chat-error" role="alert" hidden></p>`;

// Enter envia en el ordenador; en el movil hace un salto de linea.
const bindEnter = (form) => {
  form.querySelector('textarea').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    e.preventDefault();
    form.requestSubmit();
  });
};

const showError = (error) => {
  const box = document.getElementById('chat-error');
  if (!box) return;
  box.textContent = error ? chatErrorText(error) : '';
  box.hidden = !error;
};

const shell = (body) => `
  <div class="chat-page">
    <div class="container">
      <p><a href="/messages" data-link class="chat-back">← ${t('title')}</a></p>
      ${body}
    </div>
  </div>`;

const noticeHtml = (chat) => {
  if (chat.kind === 'admin') return '';
  if (!chat.my_side) return `<p class="chat-notice">${t('noticeAdmin')}</p>`;
  return `<p class="chat-notice">${t('noticeRead')}${chat.contacts_visible ? '' : ` ${t('noticeContacts')}`}</p>`;
};

const ChatPage = {
  meta() {
    return { title: t('title'), noindex: true };
  },

  async render() {
    this.data = null;
    this.target = null;
    const { id } = this._params;
    try {
      if (id) {
        this.data = (await api.get(`/chats/${encodeURIComponent(id)}`)).data;
        return this.chatHtml();
      }
      return await this.newHtml();
    } catch (error) {
      return shell(`<p class="error">${error.status === 404 || error.status === 409 ? t('errors.notFound') : t('errors.load')}</p>`);
    }
  },

  // Primer mensaje: el chat se crea al enviarlo.
  async newHtml() {
    const query = new URLSearchParams(window.location.search);
    const target = {};
    [['service', 'service'], ['listing', 'listing_id'], ['booking', 'booking_id'], ['owner', 'owner_id']].forEach(([from, to]) => {
      if (query.get(from)) target[to] = query.get(from);
    });
    const { data } = await api.get(`/chats/target?${new URLSearchParams(target)}`);
    // Con la conversacion ya abierta se va a ella; desde una ficha se sigue
    // aqui, para que el mensaje diga por que anuncio pregunta.
    if (data.chat_id && !target.listing_id) {
      this.redirect = data.chat_id;
      return '';
    }
    this.target = target;
    return shell(`
      <section class="chat-panel">
        <header class="chat-head">
          <h1>${escapeHtml(data.kind === 'admin' && auth.getRole() !== 'admin' ? t('team') : data.name)}</h1>
          ${data.about ? `<p>${aboutHtml(data.about)}</p>` : ''}
          ${data.chat_id ? `<p><a href="/messages/${escapeHtml(data.chat_id)}" data-link>${t('seeConversation')}</a></p>` : ''}
        </header>
        ${data.kind === 'service' ? `<p class="chat-notice">${t('noticeRead')} ${t('noticeContacts')}</p>` : ''}
        ${composerHtml()}
      </section>`);
  },

  chatHtml() {
    const { chat } = this.data;
    return shell(`
      <section class="chat-panel">
        <header class="chat-head">
          <h1>${escapeHtml(chatName(chat))}</h1>
          ${chat.about ? `<p>${aboutHtml(chat.about)}</p>` : ''}
        </header>
        <div id="chat-notice">${noticeHtml(chat)}</div>
        <div class="chat-scroll" id="chat-scroll" tabindex="0" role="log" aria-live="polite" aria-label="${escapeHtml(t('conversation'))}">
          <button type="button" class="btn btn-outline btn-sm" id="chat-older" hidden>${t('older')}</button>
          <ol class="chat-messages" id="chat-messages"></ol>
        </div>
        <div id="chat-foot"></div>
      </section>
      ${chat.kind === 'service' && chat.my_side ? reportHtml({ chat: chat._id }) : ''}`);
  },

  init() {
    if (this.redirect) {
      const id = this.redirect;
      this.redirect = null;
      this.replace(id);
    } else if (this.target) {
      this.initNew();
    } else if (this.data) {
      this.initChat();
    }
  },

  // Sin dejar /messages/new en el historial: «atras» vuelve a la ficha.
  replace(id) {
    window.history.replaceState({}, '', `/messages/${id}`);
    router.resolve();
  },

  initNew() {
    const form = document.getElementById('chat-composer');
    const field = document.getElementById('chat-text');
    let key = newKey();
    let sentText = '';
    bindEnter(form);
    field.focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = field.value.trim();
      const button = form.querySelector('button');
      if (!text || button.disabled) return;
      // Reintentar el mismo texto lleva la misma clave: no se duplica.
      if (sentText && sentText !== text) key = newKey();
      sentText = text;
      button.disabled = true;
      showError(null);
      try {
        const { data } = await api.post('/chats', { ...this.target, text, client_key: key });
        if (form.isConnected) this.replace(data.chat_id);
      } catch (error) {
        showError(error);
        button.disabled = false;
      }
    });
  },

  initChat() {
    const scroll = document.getElementById('chat-scroll');
    const listEl = document.getElementById('chat-messages');
    const older = document.getElementById('chat-older');
    const foot = document.getElementById('chat-foot');
    let { chat } = this.data;
    let messages = [];
    // Enviados desde aqui que el servidor aun no confirmo.
    let outbox = [];
    let quietSince = Date.now();
    let timer = null;
    let lastRead = null;

    const messageHtml = (m) => {
      const mine = chat.my_side ? m.side === chat.my_side : m.side === 'owner';
      const who = chat.my_side ? '' : `<span class="chat-who">${escapeHtml((m.side === 'owner' ? chat.owner?.name : chat.client?.name) || t('deletedAccount'))}</span>`;
      let status = `<time datetime="${escapeHtml(m.created_at)}">${escapeHtml(formatDateTime(m.created_at))}</time>`;
      if (m.state === 'sending') status = `<span>${t('sending')}</span>`;
      if (m.state === 'failed') {
        status = `<span class="chat-failed">${escapeHtml(m.error)}</span>
          <button type="button" class="chat-retry" data-retry="${escapeHtml(m.client_key)}">${t('retry')}</button>`;
      }
      return `
        <li class="chat-msg${mine ? ' is-mine' : ''}${m.state === 'failed' ? ' is-failed' : ''}">
          ${m.about ? `<span class="chat-about">${t('about')} ${aboutHtml(m.about)}</span>` : ''}
          ${who}
          <p>${escapeHtml(m.text)}</p>
          ${m.masked ? `<span class="chat-masked">${t('masked')}</span>` : ''}
          <span class="chat-meta">${status}</span>
        </li>`;
    };

    const paint = ({ stick = false } = {}) => {
      const atEnd = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
      listEl.innerHTML = [...messages, ...outbox].map(messageHtml).join('');
      if (stick || atEnd) scroll.scrollTop = scroll.scrollHeight;
    };

    const markRead = async () => {
      const last = messages[messages.length - 1];
      if (!chat.my_side || !last || document.hidden || last._id === lastRead) return;
      lastRead = last._id;
      try {
        setUnread((await api.post(`/chats/${chat._id}/read`, { up_to: last._id })).data.unread);
      } catch {
        lastRead = null;
      }
    };

    // Une por id (la consulta repite los ultimos segundos) y quita de la
    // bandeja de salida lo que ya esta guardado. Devuelve si llego algo nuevo.
    const merge = (incoming) => {
      const byId = new Map(messages.map((m) => [m._id, m]));
      const before = byId.size;
      incoming.forEach((m) => byId.set(m._id, m));
      messages = [...byId.values()].sort((a, b) => (a._id < b._id ? -1 : 1));
      const saved = new Set(messages.map((m) => m.client_key));
      outbox = outbox.filter((m) => !saved.has(m.client_key));
      return byId.size > before;
    };

    const update = (next) => {
      const changed = next.open !== chat.open || next.contacts_visible !== chat.contacts_visible;
      chat = next;
      if (changed) {
        document.getElementById('chat-notice').innerHTML = noticeHtml(chat);
        paintFoot();
      }
      return changed;
    };

    const poll = async () => {
      const last = messages[messages.length - 1];
      const { contacts_visible: contactsBefore } = chat;
      try {
        let { data } = await api.get(`/chats/${chat._id}${last ? `?after=${last._id}` : ''}`);
        update(data.chat);
        if (contactsBefore !== chat.contacts_visible) {
          // Se confirmo (o cancelo) la reserva: cambia lo tapado en los de antes.
          data = (await api.get(`/chats/${chat._id}`)).data;
          messages = [];
          older.hidden = !data.has_more;
        }
        if (merge(data.messages)) {
          quietSince = Date.now();
          paint();
        }
        markRead();
      } catch {
        // Sin red: se reintenta en la siguiente vuelta.
      }
    };

    const schedule = () => {
      clearTimeout(timer);
      if (!listEl.isConnected || document.hidden) return;
      timer = setTimeout(async () => {
        if (!listEl.isConnected) return;
        await poll();
        schedule();
      }, pollDelay(Date.now() - quietSince));
    };

    const deliver = async (item) => {
      item.state = 'sending';
      paint({ stick: true });
      try {
        const { data } = await api.post(`/chats/${chat._id}/messages`, { text: item.text, client_key: item.client_key });
        merge([data.message]);
      } catch (error) {
        item.state = 'failed';
        item.error = error.code ? chatErrorText(error) : t('notSent');
      }
      quietSince = Date.now();
      paint({ stick: true });
      schedule();
    };

    const paintFoot = () => {
      if (!chat.my_side) {
        foot.innerHTML = '';
        return;
      }
      if (!chat.open) {
        foot.innerHTML = `<p class="chat-closed">${t('closed')}${chat.my_side === 'client' && chat.about
          ? ` <a href="${escapeHtml(listingUrl(chat.about))}" data-link>${t('closedAskAgain')}</a>` : ''}</p>`;
        return;
      }
      if (foot.querySelector('form')) return;
      foot.innerHTML = composerHtml();
      const form = document.getElementById('chat-composer');
      bindEnter(form);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const field = document.getElementById('chat-text');
        const text = field.value.trim();
        if (!text) return;
        const item = { client_key: newKey(), side: chat.my_side, text };
        outbox.push(item);
        field.value = '';
        field.focus();
        deliver(item);
      });
    };

    listEl.addEventListener('click', (e) => {
      const key = e.target.closest('[data-retry]')?.dataset.retry;
      const item = key && outbox.find((m) => m.client_key === key);
      if (item) deliver(item);
    });

    older.addEventListener('click', async () => {
      older.disabled = true;
      try {
        const { data } = await api.get(`/chats/${chat._id}?before=${messages[0]._id}`);
        const height = scroll.scrollHeight;
        merge(data.messages);
        older.hidden = !data.has_more;
        paint();
        scroll.scrollTop += scroll.scrollHeight - height;
      } catch (error) {
        showError(error);
      }
      older.disabled = false;
    });

    const onVisible = async () => {
      if (!listEl.isConnected) {
        document.removeEventListener('visibilitychange', onVisible);
      } else if (!document.hidden) {
        await poll();
        schedule();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    merge(this.data.messages);
    older.hidden = !this.data.has_more;
    paintFoot();
    paint({ stick: true });
    markRead();
    schedule();
  },
};

export default ChatPage;
