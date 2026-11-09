import {
  LANGS, t, setLang, getLang, fmtDate, fmtDateTime, fmtTime, timeLeft, timeAgo,
  pickLabel, confidenceLabel, sportName,
} from './i18n.js';
import { renderAdmin } from './admin.js';
import { icons as ICONS, icon, sportIcon } from './icons.js';

/* ===================================================================== */
/* Helpers                                                                */
/* ===================================================================== */
const qs = (sel, root = document) => root.querySelector(sel);
const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));


const state = {
  boot: null,
  user: null,
  subscription: null,
  plans: [],
  providers: [],
  sports: [],
  settings: {},
  stats: { accuracy: 0, total: 0 },
  samples: null,
  route: { path: '/', parts: [] },
  favorites: new Set(),
  notifications: [],
  unread: 0,
  currency: localStorage.getItem('ss_currency') || 'RUB',
  feed: { items: [], sport: null, search: '', confidence: null, mine: false, loaded: false },
  pricing: { plan: 'p7', provider: 'cryptobot', promo: null, quote: null },
  chat: { plans: [], access: null, invite: null, plan: 'chatMonth', provider: 'platega', promo: null, loaded: false },
  express: { items: {}, list: [], stats: null, maxLegs: 5, loaded: false },
  timers: [],
};

function authToken() {
  try { return localStorage.getItem('ss_token'); } catch { return null; }
}
function setAuthToken(tokenValue, user) {
  try {
    if (tokenValue) localStorage.setItem('ss_token', tokenValue);
    if (user) localStorage.setItem('ss_user', JSON.stringify({ id: user.id, firstName: user.firstName, role: user.role }));
  } catch {}
}
function clearAuthToken() {
  try {
    localStorage.removeItem('ss_token');
    localStorage.removeItem('ss_user');
  } catch {}
}
function authHeaders(extra = {}) {
  const tok = authToken();
  return tok ? { ...extra, 'X-Session-Token': tok } : { ...extra };
}

async function api(path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: authHeaders(body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const map = {
        unauthorized: t('error.auth'),
        subscription_required: t('error.subscription'),
        admin_only: t('admin.accessDenied'),
        banned: t('error.generic'),
        rate_limited: t('error.rateLimited'),
        login_token_expired: t('auth.expired'),
        login_token_not_found: t('auth.expired'),
        demo_login_disabled: t('error.generic'),
        payments_disabled: t('error.generic'),
      };
      const err = new Error(map[data.error] || data.message || data.error || t('error.generic'));
      err.status = res.status;
      err.code = data.error;
      throw err;
    }
    return data;
  } catch (err) {
    if (err.status) throw err;
    const e = new Error(t('error.network'));
    e.network = true;
    throw e;
  }
}

function toast(message, type = 'info') {
  const root = qs('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const ic = type === 'success' ? ICONS.checkCircle : type === 'error' ? ICONS.warning : ICONS.info;
  el.innerHTML = `<span class="t-ic">${ic}</span><span>${esc(message)}</span>`;
  root.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  }, 4200);
}

function money(rub, usd) {
  if (state.currency === 'USD') return `$${formatUsd(usd)}`;
  return `${Math.round(rub)} ₽`;
}
function formatUsd(v) {
  const n = Number(v) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, '');
}

function whenLabel(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${t('common.today')}, ${fmtTime(iso)}`;
  const tmr = new Date(now.getTime() + 86400000);
  if (d.toDateString() === tmr.toDateString()) return `${t('common.tomorrow')}, ${fmtTime(iso)}`;
  return fmtDateTime(iso);
}

function sportEmoji(id) {
  return sportIcon(id, 15);
}
function sportMeta(id) {
  return state.sports.find((s) => s.id === id) || { id, accent: '#5eead4' };
}
function isPro() {
  return Boolean(state.subscription?.active);
}
/* ---------------------------- express builder ---------------------------- */
function loadExpressSelection() {
  try {
    const raw = JSON.parse(sessionStorage.getItem('ss_express') || '{}');
    state.express.items = raw && typeof raw === 'object' ? raw : {};
  } catch {
    state.express.items = {};
  }
}

function saveExpressSelection() {
  try { sessionStorage.setItem('ss_express', JSON.stringify(state.express.items)); } catch {}
}

function expressTotals(items = Object.values(state.express.items)) {
  const odds = items.reduce((acc, i) => acc * (Number(i.bookOdds) || 1), 1);
  const prob = items.reduce((acc, i) => acc * (Number(i.probability) || 0), 1) / Math.pow(100, Math.max(0, items.length - 1));
  return { odds: Math.round(odds * 100) / 100, probability: Math.round(prob * 10) / 10 };
}

function syncExpressButtons() {
  qsa('[data-ex]').forEach((btn) => {
    const on = Boolean(state.express.items[btn.dataset.ex]);
    btn.classList.toggle('on', on);
    if (btn.classList.contains('ex-btn')) btn.innerHTML = on ? ICONS.check : ICONS.plus;
    else if (btn.dataset.original) btn.innerHTML = btn.dataset.original;
  });
}

function toggleExpress(item) {
  if (!state.user) return openAuth();
  if (!isPro()) {
    toast(t('detail.needSub'), 'error');
    return navigate('/pricing');
  }
  if (state.express.items[item.id]) {
    delete state.express.items[item.id];
  } else {
    if (Object.keys(state.express.items).length >= state.express.maxLegs) {
      return toast(t('express.limit', { n: state.express.maxLegs }), 'error');
    }
    state.express.items[item.id] = item;
    toast(t('express.added'), 'success');
  }
  saveExpressSelection();
  syncExpressButtons();
  renderExpressBar();
}

function renderExpressBar() {
  const bar = qs('#express-bar');
  if (!bar) return;
  const items = Object.values(state.express.items);
  if (!items.length || !isPro()) {
    bar.innerHTML = '';
    return;
  }
  const { odds, probability } = expressTotals(items);
  bar.innerHTML = `<div class="ex-bar">
    <div class="ex-bar-left">
      <span class="ex-bar-count">${items.length}</span>
      <div>
        <strong>${t('express.builder')}</strong>
        <div class="ex-bar-events">${items.map((i) => `${sportIcon(i.sportId, 12)} <span>${esc(i.home)} — ${esc(i.away)}</span>`).join('')}</div>
      </div>
    </div>
    <div class="ex-bar-totals">
      <div><small>${t('express.odds')}</small><b>${odds.toFixed(2)}</b></div>
      <div><small>${t('express.probability')}</small><b>${probability}%</b></div>
    </div>
    <div class="ex-bar-actions">
      <button class="btn btn-primary btn-sm" data-ex-build>${ICONS.layers} ${t('express.build')}</button>
      <button class="btn btn-ghost btn-sm" data-ex-clear title="${t('express.clear')}">${ICONS.close}</button>
    </div>
  </div>`;
  qs('[data-ex-clear]', bar).addEventListener('click', () => {
    state.express.items = {};
    saveExpressSelection();
    syncExpressButtons();
    renderExpressBar();
  });
  qs('[data-ex-build]', bar).addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await api('/api/express', { method: 'POST', body: { ids: Object.keys(state.express.items) } });
      state.express.items = {};
      saveExpressSelection();
      toast(t('express.created'), 'success');
      navigate(`/express/${res.express.id}`);
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });
}

function avatarLetter(name) {
  return (name || 'S').trim().charAt(0).toUpperCase();
}

/* ===================================================================== */
/* Boot                                                                   */
/* ===================================================================== */
function hydrateStaticIcons(root = document) {
  qsa('[data-ico]', root).forEach((el) => {
    if (el.dataset.ready) return;
    el.innerHTML = icon(el.dataset.ico, Number(el.dataset.size) || 20);
    el.dataset.ready = '1';
  });
}

async function boot() {
  const savedLang = localStorage.getItem('ss_lang');
  try {
    const data = await api('/api/bootstrap');
    state.boot = data;
    state.user = data.user;
    state.subscription = data.subscription;
    state.plans = data.plans || [];
    state.providers = data.providers || [];
    state.sports = data.sports || [];
    state.settings = data.settings || {};
    state.stats = data.stats || { accuracy: 0, total: 0 };
    state.samples = data.samples || null;
    state.unread = data.unreadNotifications || 0;
    const lang = data.user?.lang || savedLang || 'ru';
    setLang(lang);
    document.documentElement.lang = getLang();
    localStorage.setItem('ss_lang', getLang());
    if (data.user) {
      if (data.sessionToken) setAuthToken(data.sessionToken, data.user);
      await loadMe();
    } else if (!authToken()) {
      // nothing to restore
    } else {
      // token was not accepted (expired/removed) — drop it
      clearAuthToken();
    }
  } catch (err) {
    console.error(err);
    toast(err.message || t('error.network'), 'error');
    setLang(savedLang || 'ru');
  }
  applyStaticTranslations();
  renderChrome();
  hydrateStaticIcons();
  loadExpressSelection();
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ex]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    toggleExpress({
      id: btn.dataset.ex,
      home: btn.dataset.home || '',
      away: btn.dataset.away || '',
      bookOdds: Number(btn.dataset.odds) || 1,
      probability: Number(btn.dataset.prob) || 0,
      sportId: btn.dataset.sport || '',
    });
    if (btn.dataset.closeModal) closeModal();
  }, true);
  hydrateLanding();
  route();
  startTicker();
}

async function loadMe() {
  const data = await api('/api/me');
  state.user = data.user;
  state.subscription = data.subscription;
  state.notifications = data.notifications || [];
  state.unread = (data.notifications || []).filter((n) => !n.read).length;
  state.favorites = new Set(data.favorites || []);
  state.referral = data.referral;
  return data;
}

function applyStaticTranslations() {
  qsa('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  qsa('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
  document.title = `${t('landing.h1').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')} — SportSignal`.replace(/\s+/g, ' ');
}

function startTicker() {
  setInterval(() => {
    qsa('[data-starts]').forEach((el) => {
      const iso = el.dataset.starts;
      const diff = new Date(iso).getTime() - Date.now();
      el.textContent = diff > 0 ? t('time.in', { t: timeLeft(iso) }) : t('live');
    });
  }, 30000);
}

/* ===================================================================== */
/* Chrome: header, footer, mobile nav                                    */
/* ===================================================================== */
function brandMarkup(sub = true) {
  return `<a class="brand" data-nav="/">
    <span class="brand-mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l5-5 3.5 3.5L21 6"/><path d="M15 6h6v6"/></svg></span>
    <span>
      <span class="brand-name">Sport<span>Signal</span></span>
      ${sub ? '<span class="brand-sub">Open data picks</span>' : ''}
    </span>
  </a>`;
}

function langSwitcher() {
  return `<div class="dropdown" id="lang-dropdown">
    <button class="lang-select" data-toggle="lang">${ICONS.globe}<span>${getLang().toUpperCase()}</span></button>
    <div class="lang-menu hidden">
      ${LANGS.map((l) => `<button class="lang-option ${l.code === getLang() ? 'active' : ''}" data-lang="${l.code}"><span class="lang-code">${l.short}</span>${l.name || l.label}</button>`).join('')}
    </div>
  </div>`;
}

function renderChrome() {
  const header = qs('#topbar');
  const user = state.user;
  header.innerHTML = `<div class="topbar-inner">
    ${brandMarkup()}
    <nav class="nav-links">
      ${user
        ? `<a class="nav-link" data-nav="/app">${t('nav.feed')}</a>
           <a class="nav-link" data-nav="/chat">${t('nav.chat')}</a>
           <a class="nav-link" data-nav="/results">${t('nav.results')}</a>
           <a class="nav-link" data-nav="/pricing">${t('nav.pricing')}</a>`
        : `<a class="nav-link" href="#features">${t('nav.features')}</a>
           <a class="nav-link" href="#pricing-section">${t('nav.pricing')}</a>
           <a class="nav-link" href="#faq">FAQ</a>`}
    </nav>
    <div class="topbar-actions">
      ${langSwitcher()}
      ${user ? `
        <div class="dropdown" id="notif-dropdown">
          <button class="btn btn-icon bell-btn" data-toggle="notif" title="${t('notif.title')}">${ICONS.bell}${state.unread ? `<span class="bell-badge">${state.unread > 9 ? '9+' : state.unread}</span>` : ''}</button>
          <div class="dropdown-menu hidden"></div>
        </div>
        <div class="dropdown" id="user-dropdown">
          <button class="avatar-btn" data-toggle="user">
            <span class="avatar-mini">${avatarLetter(state.user.firstName)}</span>
            <span class="uname">${esc(state.user.firstName)}</span>
          </button>
          <div class="dropdown-menu hidden" style="width:220px">
            <button class="lang-option" data-nav="/profile">${ICONS.user} ${t('nav.profile')}</button>
            <button class="lang-option" data-nav="/favorites">${ICONS.star} ${t('nav.favorites')}</button>
            ${state.user.role === 'admin' ? `<button class="lang-option" data-nav="/admin">${ICONS.shield} ${t('nav.admin')}</button>` : ''}
            <div class="side-sep"></div>
            <button class="lang-option" data-logout>${ICONS.logout} ${t('nav.logout')}</button>
          </div>
        </div>`
      : `<button class="btn btn-ghost" data-login>${t('nav.login')}</button>
         <button class="btn btn-primary" data-login>${t('nav.start')}</button>`}
    </div>
  </div>`;
  bindChrome(header);

  const footer = qs('#footer');
  footer.innerHTML = `<div class="footer-inner">
    <div class="footer-brand">
      ${brandMarkup(false)}
      <p>${t('footer.tagline')}</p>
      <div class="payment-note" style="margin-top:14px"><span class="pay-badge">CryptoBot</span><span class="pay-badge">xRocket</span><span class="pay-badge">Platega</span></div>
    </div>
    <div class="footer-col">
      <h4>${t('footer.product')}</h4>
      <a data-nav="/app">${t('nav.feed')}</a>
      <a data-nav="/chat">${t('nav.chat')}</a>
      <a data-nav="/results">${t('nav.results')}</a>
      <a data-nav="/pricing">${t('nav.pricing')}</a>
      <a data-nav="/favorites">${t('nav.favorites')}</a>
    </div>
    <div class="footer-col">
      <h4>${t('footer.company')}</h4>
      <a href="#faq">FAQ</a>
      <a href="#features">${t('nav.features')}</a>
      <a href="https://t.me/${state.boot?.app?.botUsername || 'SportSignalBot'}" target="_blank" rel="noopener">${t('footer.botLink')}</a>
      <a href="https://t.me/${state.settings.supportUsername || 'sportsignal_support'}" target="_blank" rel="noopener">${t('footer.contacts')}</a>
    </div>
    <div class="footer-col">
      <h4>${t('footer.language')}</h4>
      ${LANGS.map((l) => `<a data-lang="${l.code}"><span class="lang-code">${l.short}</span> ${l.label}</a>`).join('')}
    </div>
  </div>
  <div class="footer-disclaimer">${t('footer.disclaimer')}</div>
  <div class="footer-bottom">
    <span>${t('footer.rights', { year: new Date().getFullYear() })}</span>
    <span>18+ · Gambling therapy: 1-800-522-4700</span>
  </div>`;

  bindLangButtons(footer);
  bindNav(footer);

  const mobile = qs('#mobile-nav');
  if (state.user) {
    mobile.innerHTML = [
      ['/app', t('nav.feed'), ICONS.feed],
      ['/chat', t('nav.chat'), ICONS.bubble],
      ['/results', t('nav.results'), ICONS.chart],
      ['/pricing', t('nav.pricing'), ICONS.card],
      ['/profile', t('nav.profile'), ICONS.user],
    ].map(([path, label, ic]) => `<button class="mnav-item" data-nav="${path}"><span class="mnav-ic">${ic}</span><span>${label}</span></button>`).join('');
    bindNav(mobile);
  } else {
    mobile.classList.add('hidden');
  }
  updateChromeActive();
}

function updateChromeActive() {
  const active = state.route.path;
  qsa('#mobile-nav [data-nav]').forEach((el) => {
    const p = el.dataset.nav;
    const isActive = p === '/app' ? ['/app', '/'].includes(active) : active.startsWith(p);
    el.classList.toggle('active', isActive);
  });
}

function bindChrome(root) {
  bindNav(root);
  bindLangButtons(root);
  qsa('[data-login]', root).forEach((el) => el.addEventListener('click', () => openAuth()));
  qsa('[data-logout]', root).forEach((el) => el.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {});
    clearAuthToken();
    state.user = null;
    state.subscription = null;
    state.favorites = new Set();
    toast(t('auth.loggedOut'));
    renderChrome();
    navigate('/');
    refreshBoot();
  }));
  qsa('[data-toggle]', root).forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const kind = btn.dataset.toggle;
      const parent = btn.closest('.dropdown');
      const menu = parent?.querySelector('.dropdown-menu, .lang-menu');
      const wasHidden = menu?.classList.contains('hidden');
      closeAllDropdowns();
      if (menu && wasHidden) {
        menu.classList.remove('hidden');
        if (kind === 'notif') renderNotifMenu(menu);
      }
    });
  });
}

function notifIcon(type) {
  const map = {
    payment: ICONS.card,
    result: ICONS.bell,
    referral: ICONS.gift,
    promo: ICONS.sparkles,
    broadcast: ICONS.megaphone,
    chat: ICONS.key,
    express: ICONS.layers,
    upcoming: ICONS.clock,
  };
  return map[type] || ICONS.info;
}

function closeAllDropdowns() {
  qsa('.dropdown-menu, .lang-menu').forEach((m) => m.classList.add('hidden'));
}
document.addEventListener('click', () => closeAllDropdowns());

function bindLangButtons(root) {
  qsa('[data-lang]', root).forEach((el) => {
    el.addEventListener('click', async (e) => {
      e.preventDefault();
      await switchLang(el.dataset.lang);
    });
  });
}

function bindNav(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  qsa('[data-nav]', root).forEach((el) => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('click', (e) => {
      e.preventDefault();
      navigate(el.dataset.nav);
    });
  });
}

async function switchLang(lang) {
  setLang(lang);
  localStorage.setItem('ss_lang', lang);
  if (state.user) {
    try { await api('/api/me', { method: 'PATCH', body: { lang } }); state.user.lang = lang; } catch {}
  }
  applyStaticTranslations();
  renderChrome();
  hydrateLanding();
  route();
}

/* ===================================================================== */
/* Landing                                                                */
/* ===================================================================== */
function hydrateLanding() {
  const s = state.stats || {};
  const setText = (sel, val) => { const el = qs(sel); if (el) el.textContent = val; };
  setText('#hero-accuracy', `${s.accuracy || 0}%`);
  setText('#stat-accuracy', `${s.accuracy || 0}%`);
  setText('#stat-total', String(s.checked || s.total || 0));
  setText('#stat-sports', String(state.samples?.events || 0));

  const ring = qs('#accuracy-ring');
  if (ring) {
    ring.style.setProperty('--pct', Math.min(100, s.accuracy || 0));
    ring.querySelector('span').textContent = `${s.accuracy || 0}%`;
  }
  setText('#accuracy-big', `${s.accuracy || 0}%`);

  const bars = qs('#sport-bars');
  if (bars) {
    const entries = Object.entries(s.bySport || {}).sort((a, b) => b[1].accuracy - a[1].accuracy).slice(0, 6);
    bars.innerHTML = entries.map(([id, v]) => `
      <div class="bar-row">
        <span class="bar-label">${sportIcon(id, 14)} ${esc(sportName(sportMeta(id)))}</span>
        <span class="bar-track"><i class="bar-fill" style="width:${v.accuracy}%"></i></span>
        <span class="bar-value">${v.accuracy}%</span>
      </div>`).join('') || `<p class="muted" style="font-size:12px">${t('admin.noData')}</p>`;
  }

  const preview = qs('#hero-preview');
  if (preview) {
    const picks = state.samples?.picks || [];
    if (picks.length) {
      preview.innerHTML = picks.slice(0, 3).map((p) => `
        <div class="preview-card" data-open-pick="${p.id}">
          <div class="pv-top"><span class="pv-league">${sportEmoji(p.sportId)} ${esc(p.leagueName)}</span><span>${fmtTime(p.startsAt)}</span></div>
          <div class="pv-match">
            <div>
              <div class="pv-team">${esc(p.home)}</div>
              <div class="pv-team" style="margin-top:5px;color:var(--muted);font-weight:600">${esc(p.away)}</div>
            </div>
            <div class="pv-prob">${t('feed.probability')}<br><b>${Math.round(p.probability)}%</b></div>
          </div>
          <div class="pv-bottom">
            <span class="pv-pick"><span>${esc(pickLabel(p))}</span><b>${formatOdds(p.bookOdds)}</b></span>
          </div>
        </div>`).join('');
      qsa('[data-open-pick]', preview).forEach((el) => el.addEventListener('click', () => openDetail(el.dataset.openPick)));
    }
  }

  renderSpotlight();
  renderPricingGrid('#pricing-grid');

  const heroCta = qs('#hero-cta');
  const finalCta = qs('#final-cta');
  [heroCta, finalCta].forEach((btn) => {
    if (!btn) return;
    btn.onclick = () => (state.user ? navigate('/app') : openAuth());
  });
  qsa('.landing a[href="#feed"]').forEach((a) => {
    a.onclick = (e) => { e.preventDefault(); navigate(state.user ? '/app' : '/'); openAuth(); };
  });
}

function formatOdds(v) {
  return Number(v || 0).toFixed(2);
}

function renderSpotlight() {
  const wrap = qs('#spotlight');
  if (!wrap) return;
  const picks = state.samples?.picks || [];
  if (!picks.length) {
    wrap.innerHTML = `<div class="spotlight-empty">${t('landing.spotlightEmpty')}</div>`;
    return;
  }
  const main = picks[0];
  const rest = picks.slice(1, 3);
  wrap.innerHTML = `
    <article class="card" style="cursor:pointer" data-open-pick="${main.id}">
      <div class="pick-league" style="margin-bottom:14px"><span class="em">${sportEmoji(main.sportId)}</span><span>${esc(main.leagueName)}</span></div>
      <div class="detail-teams">
        <div><div class="detail-team">${esc(main.home)}</div><small class="muted">${t('pick.short.home')}</small></div>
        <div class="detail-vs">—</div>
        <div style="text-align:right"><div class="detail-team">${esc(main.away)}</div><small class="muted">${t('pick.short.away')}</small></div>
      </div>
      <div class="prob-panel">
        <div class="ring" style="--pct:${main.probability}"><span>${Math.round(main.probability)}%</span></div>
        <div class="prob-info">
          <div class="prob-pick">${esc(pickLabel(main))}</div>
          <div class="prob-sub">${t('feed.odds')} ${formatOdds(main.bookOdds)} · ${confidenceLabel(main.confidence)}</div>
        </div>
      </div>
      <div class="pick-meta" style="margin-top:14px">
        <span class="badge badge-teal">${ICONS.fire} ${t('feed.pickOfDay')}</span>
        <span style="margin-left:auto">${whenLabel(main.startsAt)}</span>
      </div>
    </article>
    <div class="spotlight-list">
      ${rest.map((p) => `
        <article class="spotlight-item" data-open-pick="${p.id}">
          <div class="ring-mini" style="--pct:${p.probability}"><span>${Math.round(p.probability)}%</span></div>
          <div style="min-width:0;flex:1">
            <div style="font-size:12.5px;font-weight:650">${esc(p.home)} — ${esc(p.away)}</div>
            <div style="font-size:10.5px;color:var(--muted);margin-top:2px">${sportIcon(p.sportId, 13)} ${esc(p.leagueName)} · ${whenLabel(p.startsAt)}</div>
          </div>
          <span class="badge">${esc(pickLabel(p, true))}</span>
        </article>`).join('')}
      <a class="btn btn-ghost btn-block" data-nav="/app" style="margin-top:2px">${t('landing.allPicks')} ${ICONS.arrow}</a>
    </div>`;
  qsa('[data-open-pick]', wrap).forEach((el) => el.addEventListener('click', () => openDetail(el.dataset.openPick)));
  bindNav(wrap);
}

function renderPricingGrid(targetSel) {
  const wrap = qs(targetSel);
  if (!wrap) return;
  wrap.innerHTML = state.plans.map((p) => {
    const price = state.currency === 'USD' ? `$${formatUsd(p.priceUsd)}` : `${p.priceRub} ₽`;
    const perDay = state.currency === 'USD' ? `$${formatUsd(p.perDayUsd)}` : `${p.perDayRub} ₽`;
    return `<article class="price-card ${p.popular ? 'popular' : ''}">
      ${p.popular ? `<span class="price-tag">${t('pricing.popular')}</span>` : ''}
      <span class="price-days">${p.days === 1 ? t('pricing.oneDay') : t('pricing.days', { n: p.days })}</span>
      <div class="price-value"><strong>${price}</strong><span>${t('common.perDay')}</span></div>
      <div class="price-per">${perDay}${t('common.perDay')}${p.savePct > 0 ? ` · <span class="price-save">${t('pricing.save', { pct: p.savePct })}</span>` : ''}</div>
      <button class="btn ${p.popular ? 'btn-primary' : 'btn-ghost'}" data-plan="${p.key}">${t('pricing.buy')}</button>
    </article>`;
  }).join('');
  qsa('[data-plan]', wrap).forEach((btn) => btn.addEventListener('click', () => {
    if (!state.user) return openAuth();
    state.pricing.plan = btn.dataset.plan;
    navigate('/pricing');
  }));
}

/* currency toggle */
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-currency]');
  if (!btn) return;
  state.currency = btn.dataset.currency;
  localStorage.setItem('ss_currency', state.currency);
  qsa('[data-currency]').forEach((b) => b.classList.toggle('active', b.dataset.currency === state.currency));
  renderPricingGrid('#pricing-grid');
});

/* ===================================================================== */
/* Auth                                                                   */
/* ===================================================================== */
function modalRoot() { return qs('#modal-root'); }
function closeModal() {
  clearInterval(loginPoller);
  modalRoot().innerHTML = '';
  document.body.classList.remove('modal-open');
  document.removeEventListener('keydown', escClose);
}
function openModal(html, { wide = false, onMount } = {}) {
  const root = modalRoot();
  root.innerHTML = `<div class="modal-backdrop"><div class="modal ${wide ? 'wide' : ''}">${html}</div></div>`;
  document.body.classList.add('modal-open');
  const backdrop = qs('.modal-backdrop', root);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
  qsa('[data-close-modal]', root).forEach((b) => b.addEventListener('click', closeModal));
  document.addEventListener('keydown', escClose);
  if (onMount) onMount(root);
}
function escClose(e) { if (e.key === 'Escape') closeModal(); }

let loginPoller = null;
async function openAuth() {
  let ref = null;
  try { ref = new URLSearchParams(location.search).get('ref'); } catch {}
  openModal(`
    <div class="auth-modal">
      <div class="auth-logo"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M3 17l5-5 3.5 3.5L21 6"/><path d="M15 6h6v6"/></svg></div>
      <h3>${t('auth.title')}</h3>
      <p>${t('auth.subtitle')}</p>
      <div id="auth-body"><div class="loading"><span class="spinner"></span>${t('common.loading')}</div></div>
    </div>`, {
    wide: false,
    onMount: async (root) => {
      qsa('[data-close-modal]', root).forEach((b) => b.addEventListener('click', closeModal));
      try {
        const data = await api('/api/auth/telegram/start', { method: 'POST', body: { ref, lang: getLang() } });
        renderAuthBody(root, data);
      } catch (err) {
        qs('#auth-body', root).innerHTML = `<p class="muted">${esc(err.message)}</p>`;
      }
    },
  });
}

function renderAuthBody(root, data) {
  const body = qs('#auth-body', root);
  const demoMode = data.demoMode || state.boot?.app?.demoMode;
  body.innerHTML = `
    <div class="qr-wrap">
      <div class="qr-canvas" id="qr-target"></div>
      <div class="auth-link-box">
        <code>${esc(data.url)}</code>
        <button class="tiny-btn" data-copy="${esc(data.url)}">${t('common.copy')}</button>
      </div>
    </div>
    <div class="auth-steps">
      <div class="auth-step"><span class="n">1</span><span>${t('auth.step1')}</span></div>
      <div class="auth-step"><span class="n">2</span><span>${t('auth.step2')}</span></div>
      <div class="auth-step"><span class="n">3</span><span>${t('auth.step3')}</span></div>
    </div>
    <a class="btn ${demoMode ? 'btn-outline' : 'btn-primary'} btn-block btn-lg" href="${esc(data.url)}" target="_blank" rel="noopener" ${demoMode ? 'data-demo-telegram' : ''}>${demoMode ? ICONS.telegram : ''}${t('auth.openTelegram')}</a>
    ${demoMode ? `
      <div class="auth-divider">${t('auth.or')}</div>
      <button class="btn btn-ghost btn-block" data-simulate="${esc(data.token)}">${t('auth.demoConfirm')}</button>
      <button class="btn btn-outline btn-block" data-demo-admin style="margin-top:8px">${ICONS.shield} ${t('auth.demoAdmin')}</button>
      <p class="demo-note">${t('auth.demoNote')}</p>` : ''}
    <div class="auth-status"><span class="spinner"></span><span>${t('auth.waiting')}</span></div>
    <p class="demo-note">${t('auth.terms')}</p>`;

  const qrTarget = qs('#qr-target', body);
  if (qrTarget && window.qrcode) {
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(data.url);
      qr.make();
      qrTarget.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0 });
      const svg = qrTarget.querySelector('svg');
      if (svg) { svg.setAttribute('width', '152'); svg.setAttribute('height', '152'); }
    } catch (e) { console.warn(e); }
  }
  qsa('[data-copy]', body).forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
  qsa('[data-demo-telegram]', body).forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    toast(t('auth.demoNote'), 'info');
  }));
  qsa('[data-demo-admin]', body).forEach((b) => b.addEventListener('click', async () => {
    try {
      b.disabled = true;
      const res = await api('/api/auth/demo', { method: 'POST', body: { admin: true } });
      setAuthToken(res.sessionToken, res.user);
      await onLoggedIn();
    } catch (err) { toast(err.message, 'error'); b.disabled = false; }
  }));
  qsa('[data-simulate]', body).forEach((b) => b.addEventListener('click', async () => {
    try {
      b.disabled = true;
      const res = await api('/api/auth/telegram/simulate', { method: 'POST', body: { token: b.dataset.simulate } });
      setAuthToken(res.sessionToken, res.user);
      await onLoggedIn();
    } catch (err) {
      toast(err.message, 'error');
      b.disabled = false;
    }
  }));

  clearInterval(loginPoller);
  loginPoller = setInterval(async () => {
    try {
      const res = await api(`/api/auth/telegram/status?token=${encodeURIComponent(data.token)}`);
      if (res.status === 'confirmed') {
        clearInterval(loginPoller);
        if (res.sessionToken) setAuthToken(res.sessionToken, res.user);
        await onLoggedIn();
      } else if (res.status === 'expired') {
        clearInterval(loginPoller);
        const status = qs('.auth-status', body);
        if (status) status.innerHTML = `<span>${ICONS.warning} ${t('auth.expired')}</span> <button class="tiny-btn" data-refresh>${t('auth.refresh')}</button>`;
        const rb = qs('[data-refresh]', body);
        if (rb) rb.addEventListener('click', () => openAuth());
      }
    } catch {}
  }, 2200);
}

async function onLoggedIn() {
  clearInterval(loginPoller);
  closeModal();
  await refreshBoot();
  if (!state.user) return;
  toast(t('onboard.welcome', { name: state.user.firstName }), 'success');
  if (!state.user.onboardingDone) {
    openOnboarding();
  } else {
    navigate('/app');
  }
}

async function refreshBoot() {
  const data = await api('/api/bootstrap');
  state.boot = data;
  state.user = data.user;
  state.subscription = data.subscription;
  state.sports = data.sports || [];
  state.plans = data.plans || [];
  state.providers = data.providers || [];
  state.settings = data.settings || {};
  state.stats = data.stats || state.stats;
  state.samples = data.samples || state.samples;
  state.unread = data.unreadNotifications || 0;
  if (state.user) {
    state.user.lang = state.user.lang || getLang();
    await loadMe();
  } else {
    state.favorites = new Set();
    state.notifications = [];
  }
  renderChrome();
  hydrateLanding();
  route();
}

/* onboarding ---------------------------------------------------------- */
let onboardDraft = { lang: getLang(), sports: [] };
function openOnboarding() {
  onboardDraft = { lang: getLang(), sports: state.user?.sports?.length ? [...state.user.sports] : [] };
  let step = 1;
  const render = (root) => {
    const body = qs('#onboard-body', root);
    if (!body) return;
    const allSports = state.sports;
    body.innerHTML = `
      <div class="onboard-progress">${[1, 2, 3].map((i) => `<span class="seg ${i <= step ? 'done' : ''}"></span>`).join('')}</div>
      <h3 style="font-size:20px">${t('onboard.title')}</h3>
      <p class="muted" style="font-size:13px;margin-top:6px">${t('onboard.sub')}</p>
      ${step === 1 ? `
        <div class="detail-section"><h4>${t('onboard.step1')}</h4>
          <div class="lang-row">
            ${LANGS.map((l) => `<button class="chip-btn ${onboardDraft.lang === l.code ? 'active' : ''}" data-ob-lang="${l.code}"><span class="lang-code">${l.short}</span>${l.label}</button>`).join('')}
          </div>
        </div>` : ''}
      ${step === 2 ? `
        <div class="detail-section"><h4>${t('onboard.step2')} · ${t('onboard.selected', { n: onboardDraft.sports.length })}</h4>
          <div class="sport-grid">
            ${allSports.map((s) => `<button class="sport-tile ${onboardDraft.sports.includes(s.id) ? 'on' : ''}" data-ob-sport="${s.id}">
              <span class="em">${sportIcon(s.id, 18)}</span>
              <span><strong>${esc(sportName(s))}</strong><small>${s.type === 'esport' ? 'Esports' : 'Sport'} · ${s.upcoming || 0} ${t('feed.tabUpcoming').toLowerCase()}</small></span>
              <span class="check">${ICONS.check}</span>
            </button>`).join('')}
          </div>
          <p class="muted" style="font-size:11px">${t('onboard.hint')}</p>
        </div>` : ''}
      ${step === 3 ? `
        <div class="detail-section" style="text-align:center;padding:16px 0">
          <div class="success-mark" style="margin-bottom:12px">${ICONS.sparkles}</div>
          <h3 style="font-size:18px">${t('onboard.welcome', { name: state.user?.firstName || '' })}</h3>
          <p class="muted" style="font-size:13px;margin-top:6px">${t('onboard.done')}</p>
          <div class="trial-note" style="justify-content:center">${ICONS.gift} ${t('onboard.trialNote')}</div>
        </div>` : ''}
      <div class="modal-actions">
        ${step > 1 ? `<button class="btn btn-ghost" data-ob-back>${t('onboard.back')}</button>` : `<button class="btn btn-ghost" data-close-modal>${t('common.cancel')}</button>`}
        ${step < 3
          ? `<button class="btn btn-primary" data-ob-next>${t('onboard.next')}</button>`
          : `<button class="btn btn-primary" data-ob-finish>${t('onboard.letsGo')}</button>`}
      </div>`;
    bindNav(root);
    qsa('[data-ob-lang]', body).forEach((b) => b.addEventListener('click', async () => {
      onboardDraft.lang = b.dataset.obLang;
      await switchLang(b.dataset.obLang);
      render(root);
    }));
    qsa('[data-ob-sport]', body).forEach((b) => b.addEventListener('click', () => {
      const id = b.dataset.obSport;
      onboardDraft.sports = onboardDraft.sports.includes(id)
        ? onboardDraft.sports.filter((x) => x !== id)
        : [...onboardDraft.sports, id];
      b.classList.toggle('on');
      const counter = qs('[data-ob-counter]', body);
      if (counter) counter.textContent = String(onboardDraft.sports.length);
    }));
    qsa('[data-ob-next]', body).forEach((b) => b.addEventListener('click', () => {
      if (step === 2 && !onboardDraft.sports.length) return toast(t('onboard.required'), 'error');
      step = Math.min(3, step + 1);
      render(root);
    }));
    qsa('[data-ob-back]', body).forEach((b) => b.addEventListener('click', () => { step = Math.max(1, step - 1); render(root); }));
    qsa('[data-ob-finish]', body).forEach((b) => b.addEventListener('click', async () => {
      try {
        await api('/api/me/onboarding', { method: 'POST', body: { sports: onboardDraft.sports, lang: onboardDraft.lang } });
        await refreshBoot();
        closeModal();
        navigate('/app');
      } catch (err) { toast(err.message, 'error'); }
    }));
  };
  openModal(`<div class="onboarding" id="onboard-body"></div>`, { wide: true, onMount: (root) => render(root) });
}

/* ===================================================================== */
/* Router                                                                 */
/* ===================================================================== */
const ROUTES = ['/', '/app', '/favorites', '/results', '/chat', '/express', '/pricing', '/profile', '/admin', '/pay'];

function parseRoute() {
  let path = location.pathname.replace(/\/+$/, '') || '/';
  if (path === '') path = '/';
  const parts = path.split('/').filter(Boolean);
  if (path.startsWith('/pay/')) return { path: '/pay', parts: parts.slice(1) };
  if (path.startsWith('/express/')) return { path: '/express', parts: parts.slice(1) };
  if (ROUTES.includes(path)) return { path, parts: [] };
  return { path: '/', parts: [] };
}

function navigate(path, { replace = false } = {}) {
  if (replace) history.replaceState({}, '', path);
  else history.pushState({}, '', path);
  route();
  try { window.scrollTo({ top: 0, behavior: 'auto' }); } catch {}
}

function route() {
  const r = parseRoute();
  state.route = r;
  closeAllDropdowns();
  const landing = qs('#landing');
  const app = qs('#app');
  const footer = qs('#footer');
  const mobile = qs('#mobile-nav');

  if (r.path === '/') {
    landing.classList.remove('hidden');
    app.classList.add('hidden');
    footer.classList.remove('hidden');
    mobile.classList.add('hidden');
    hydrateLanding();
    updateChromeActive();
    return;
  }

  landing.classList.add('hidden');
  app.classList.remove('hidden');
  footer.classList.toggle('hidden', r.path !== '/pay');
  mobile.classList.toggle('hidden', !state.user);

  if (!state.user && r.path !== '/pay') {
    app.innerHTML = `<div class="empty-state"><div class="icon-badge">${ICONS.lock}</div><h3>${t('error.auth')}</h3><p>${t('auth.subtitle')}</p><button class="btn btn-primary" data-login style="margin-top:16px">${t('nav.login')}</button></div>`;
    qsa('[data-login]').forEach((b) => b.addEventListener('click', openAuth));
    return;
  }

  updateChromeActive();
  switch (r.path) {
    case '/app': renderFeed(); break;
    case '/favorites': renderFavorites(); break;
    case '/results': renderResults(); break;
    case '/chat': renderChat(); break;
    case '/express': renderExpress(r.parts[0]); break;
    case '/pricing': renderPricingPage(); break;
    case '/profile': renderProfile(); break;
    case '/admin': renderAdminPage(); break;
    case '/pay': renderPayPage(r.parts[0]); break;
    default: renderFeed();
  }
}

window.addEventListener('popstate', route);

/* ===================================================================== */
/* App shell                                                              */
/* ===================================================================== */
function sideNav(active) {
  const items = [
    ['/app', 'ball', t('nav.feed')],
    ['/chat', 'bubble', t('nav.chat')],
    ['/results', 'chart', t('nav.results')],
    ['/favorites', 'star', t('nav.favorites')],
    ['/pricing', 'card', t('nav.pricing')],
    ['/profile', 'user', t('nav.profile')],
  ];
  return `<aside class="side-nav">
    ${items.map(([path, ic, label]) => `<button class="side-link ${active === path ? 'active' : ''}" data-nav="${path}"><span class="ic">${ICONS[ic]}</span>${label}</button>`).join('')}
    ${state.user?.role === 'admin' ? `<div class="side-sep"></div><div class="side-label">Admin</div>
      <button class="side-link ${active === '/admin' ? 'active' : ''}" data-nav="/admin"><span class="ic">${ICONS.shield}</span>${t('nav.admin')}</button>` : ''}
  </aside>`;
}

function subPill() {
  const s = state.subscription;
  if (!s) return '';
  if (s.active) {
    const trial = s.plan === 'trial';
    return `<span class="sub-pill">${trial ? ICONS.gift : ICONS.zap} ${trial ? t('pricing.trial') : t('pricing.current')} · ${t('pricing.daysLeft', { days: s.daysLeft })}</span>`;
  }
  return `<span class="sub-pill expired">${ICONS.warning} ${t('pricing.expired')}</span>`;
}

function appShell(active, content, title = '', sub = '') {
  const app = qs('#app');
  app.innerHTML = `
    <div class="app-header">
      <div>
        <h1 class="app-title">${title}</h1>
        ${sub ? `<p class="app-sub">${sub}</p>` : ''}
      </div>
      <div class="app-header-actions">
        ${subPill()}
        <button class="btn btn-ghost btn-sm" data-nav="/express" title="${t('express.mine')}">${ICONS.layers} <span class="hdr-label">${t('express.mine')}</span></button>
        <button class="btn btn-ghost btn-sm hide-sm" data-nav="/favorites" title="${t('nav.favorites')}">${ICONS.star}</button>
        <button class="btn btn-ghost btn-sm" data-nav="/pricing">${ICONS.card} <span class="hdr-label">${t('nav.pricing')}</span></button>
      </div>
    </div>
    <div class="app-layout">
      ${sideNav(active)}
      <div class="app-body">${content}</div>
    </div>`;
  bindNav(app);
}

function banner() {
  const s = state.subscription;
  if (!s) return '';
  if (!s.active) {
    return `<div class="paywall-banner">
      <div><h3>${t('feed.expiredBannerTitle')}</h3><p>${t('feed.expiredBannerSub')}</p></div>
      <button class="btn btn-primary" data-nav="/pricing">${t('pricing.buy')}</button>
    </div>`;
  }
  if (s.plan === 'trial') {
    const price = state.plans.find((p) => p.days === 1)?.priceRub || 30;
    return `<div class="paywall-banner" style="border-color:rgba(94,234,212,.25);background:linear-gradient(120deg,rgba(94,234,212,.08),rgba(125,211,252,.05))">
      <div><h3 class="h-with-ic">${ICONS.gift} ${t('feed.trialBannerTitle')}</h3><p>${t('feed.trialBannerSub', { days: s.daysLeft, price })}</p></div>
      <button class="btn btn-ghost" data-nav="/pricing">${t('pricing.buy')}</button>
    </div>`;
  }
  return '';
}

/* ===================================================================== */
/* Feed                                                                   */
/* ===================================================================== */
let feedAbort = null;
async function renderFeed() {
  const app = qs('#app');
  try { await loadMe(); } catch {}
  const sports = state.sports;
  const f = state.feed;
  const title = state.user ? t('feed.greeting', { name: state.user.firstName }) : t('feed.title');
  const mineSports = (state.user?.sports || []).map((id) => sportName(sportMeta(id))).join(', ');
  const sub = mineSports && !f.sport ? t('feed.subPersonal', { sports: mineSports }) : t('feed.sub');

  appShell('/app', `
    ${banner()}
    <div id="potd"></div>
    <div class="toolbar">
      <div class="sport-chips" id="sport-chips">
        <button class="chip-btn ${!f.sport && !f.mine ? 'active' : ''}" data-sport="">${t('feed.all')}</button>
        ${state.user?.sports?.length ? `<button class="chip-btn ${f.mine ? 'active' : ''}" data-mine>${ICONS.star} ${t('feed.mySports')}</button>` : ''}
        ${sports.map((s) => `<button class="chip-btn ${f.sport === s.id ? 'active' : ''}" data-sport="${s.id}"><span class="em">${sportIcon(s.id, 15)}</span>${esc(sportName(s))}</button>`).join('')}
      </div>
      <div class="search-box">${ICONS.search}<input id="feed-search" placeholder="${t('feed.search')}" value="${esc(f.search)}" /></div>
      <button class="btn btn-ghost btn-sm" data-nav="/express">${ICONS.layers} ${t('express.mine')}</button>
      <select class="select" id="confidence-filter">
        <option value="">${t('feed.allConfidence')}</option>
        <option value="high" ${f.confidence === 'high' ? 'selected' : ''}>${t('confidence.high')}</option>
        <option value="medium" ${f.confidence === 'medium' ? 'selected' : ''}>${t('confidence.medium')}</option>
        <option value="low" ${f.confidence === 'low' ? 'selected' : ''}>${t('confidence.low')}</option>
      </select>
    </div>
    <div id="feed-list"><div class="loading"><span class="spinner"></span>${t('common.loading')}</div></div>
    <p class="feed-note">${ICONS.warning} <span>${t('detail.disclaimer')}</span></p>
    <div id="express-bar"></div>
  `, title, sub);

  qs('#sport-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-sport]');
    const mine = e.target.closest('[data-mine]');
    if (mine) { f.mine = true; f.sport = null; }
    else if (chip) { f.sport = chip.dataset.sport || null; f.mine = false; }
    else return;
    renderFeed();
  });
  let debounce;
  qs('#feed-search').addEventListener('input', (e) => {
    f.search = e.target.value;
    clearTimeout(debounce);
    debounce = setTimeout(loadFeed, 280);
  });
  qs('#confidence-filter').addEventListener('change', (e) => { f.confidence = e.target.value || null; loadFeed(); });

  await loadFeed();
}

async function loadFeed() {
  const f = state.feed;
  const list = qs('#feed-list');
  if (!list) return;
  const params = new URLSearchParams();
  if (f.sport) params.set('sport', f.sport);
  if (f.search) params.set('search', f.search);
  if (f.confidence) params.set('confidence', f.confidence);
  try {
    if (feedAbort) feedAbort.abort();
    feedAbort = new AbortController();
    const res = await fetch(`/api/feed?${params}`, { signal: feedAbort.signal, headers: authHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'error');
    let items = data.items || [];
    f.items = items;
    if (f.mine && state.user?.sports?.length) {
      items = items.filter((p) => state.user.sports.includes(p.sportId));
    }
    const unlocked = items.filter((p) => !p.locked).length;
    f.loaded = true;
    if (!items.length) {
      list.innerHTML = `<div class="empty-state"><div class="icon-badge">${ICONS.calendar}</div><h3>${t('feed.empty')}</h3><p>${t('feed.emptySub')}</p></div>`;
      return;
    }
    const potd = data.pickOfTheDay;
    const potdWrap = qs('#potd');
    if (potdWrap) potdWrap.innerHTML = potd && !potd.locked ? potdCard(potd) : '';
    if (potd && !potd.locked) {
      qs('[data-potd-open]')?.addEventListener('click', () => openDetail(potd.id));
    }
    list.innerHTML = `
      <div class="pick-grid">${items.map((p) => pickCard(p)).join('')}</div>
      ${!isPro() && items.length > unlocked ? `<p class="muted" style="font-size:11.5px;text-align:center;margin-top:16px">${t('feed.lockedCards', { n: items.length - unlocked })}</p>` : ''}`;
    renderExpressBar();
    qsa('[data-pick]', list).forEach((el) => el.addEventListener('click', (e) => {
      if (e.target.closest('[data-fav]') || e.target.closest('[data-ex]')) return;
      openDetail(el.dataset.pick);
    }));
    qsa('[data-fav]', list).forEach((el) => el.addEventListener('click', async (e) => {
      e.stopPropagation();
      await toggleFavorite(el.dataset.fav);
    }));
    qsa('[data-locked-open]', list).forEach((el) => el.addEventListener('click', () => {
      if (!state.user) return openAuth();
      if (!isPro()) return navigate('/pricing');
      openDetail(el.dataset.lockedOpen);
    }));
  } catch (err) {
    if (err.name === 'AbortError') return;
    list.innerHTML = `<div class="empty-state"><div class="icon-badge warn">${ICONS.warning}</div><h3>${t('common.error')}</h3><p>${esc(err.message)}</p><button class="btn btn-ghost" onclick="location.reload()" style="margin-top:14px">${t('common.retry')}</button></div>`;
  }
}

function potdCard(p) {
  const meta = sportMeta(p.sportId);
  return `<div class="potd">
    <div class="potd-glow"></div>
    <div class="potd-main">
      <div class="potd-top"><span class="badge badge-teal">${ICONS.fire} ${t('feed.pickOfDay')}</span><span class="muted" style="font-size:11px">${sportIcon(p.sportId, 13)} ${esc(p.leagueName)} · ${whenLabel(p.startsAt)}</span></div>
      <div class="potd-teams">
        <div class="potd-team">${esc(p.home)}<span>${t('pick.short.home')}</span></div>
        <div class="potd-vs">—</div>
        <div class="potd-team right">${esc(p.away)}<span>${t('pick.short.away')}</span></div>
      </div>
      <div class="potd-pick">
        <div>
          <small>${t(`market.${p.market}`)}</small>
          <strong>${esc(pickLabel(p, true))}</strong>
        </div>
        <div class="potd-odds"><small>${t('feed.odds')}</small><strong>${formatOdds(p.bookOdds)}</strong></div>
      </div>
    </div>
    <div class="potd-side">
      <div class="ring" style="--pct:${p.probability}"><span>${Math.round(p.probability)}%</span></div>
      <span class="muted" style="font-size:10.5px;text-align:center">${t('feed.probability')} · ${confidenceLabel(p.confidence)}</span>
      <button class="btn btn-primary btn-sm" data-potd-open>${t('feed.details')}</button>
    </div>
  </div>`;
}

function pickCard(p) {
  const finished = p.status === 'won' || p.status === 'lost';
  const locked = p.locked;
  const fav = p.favorite || state.favorites.has(p.id);
  const soon = !finished && new Date(p.startsAt).getTime() - Date.now() < 3 * 3600000;
  const meta = sportMeta(p.sportId);
  const scoreHtml = finished && p.scoreHome != null
    ? `<div class="pick-score">${p.scoreHome} : ${p.scoreAway}<span class="muted">${t('detail.finished')}</span></div>`
    : '';
  return `<article class="pick-card ${locked ? 'locked' : ''} ${fav ? 'is-fav' : ''} ${finished ? 'finished' : ''}" data-pick="${p.id}">
    ${finished
      ? `<span class="result-badge badge ${p.status === 'won' ? 'badge-win' : 'badge-loss'}">${p.status === 'won' ? ICONS.check + ' ' + t('result.won') : ICONS.close + ' ' + t('result.lost')}</span>`
      : (!locked && isPro() ? `<button class="fav-btn ${fav ? 'on' : ''}" data-fav="${p.id}" aria-label="${t('feed.addFav')}">${fav ? ICONS.starFill : ICONS.star}</button>` : '')}
    <div class="pick-top">
      <div class="pick-league"><span class="em">${sportIcon(p.sportId, 14)}</span><span>${esc(p.leagueName)}</span></div>
      <div class="pick-time ${soon ? 'soon' : ''}" data-starts="${p.startsAt}">${finished ? fmtDateTime(p.startsAt) : whenLabel(p.startsAt)}</div>
    </div>
    <div class="pick-teams">
      <div class="pick-teams-names">
        <div class="pick-team">${esc(p.home)}</div>
        <div class="pick-team">${esc(p.away)}</div>
      </div>
      ${scoreHtml}
    </div>
    <div class="pick-pick">
      <div class="pick-pick-label">
        <small>${locked ? t('feed.lockedTitle') : t(`market.${p.market}`)}</small>
        <strong>${locked ? '•••••' : esc(pickLabel(p))}</strong>
      </div>
      ${locked
        ? `<span style="color:var(--muted)">${ICONS.lock}</span>`
        : `<div class="ring-mini" style="--pct:${p.probability || 0}"><span>${Math.round(p.probability)}%</span></div>`}
    </div>
    <div class="pick-meta">
      ${locked
        ? `<span>${t('feed.probability')} ~${p.probabilityRange || '55-65'}%</span><span style="margin-left:auto">${t('feed.odds')} ${ICONS.lock}</span>`
        : `<span>${t('feed.probability')} <b>${Math.round(p.probability)}%</b></span>
           <span>${t('feed.odds')} <b>${formatOdds(p.bookOdds)}</b></span>
           <span class="badge" style="font-size:9.5px;padding:2px 7px">${confidenceLabel(p.confidence)}</span>
           <button class="ex-btn ${state.express.items[p.id] ? 'on' : ''}" data-ex="${p.id}" data-home="${esc(p.home)}" data-away="${esc(p.away)}" data-odds="${p.bookOdds}" data-prob="${p.probability}" data-sport="${p.sportId}" title="${t('express.add')}">${state.express.items[p.id] ? ICONS.check : ICONS.plus}</button>`}
      ${finished ? `<span style="margin-left:auto">${whenLabel(p.settledAt || p.startsAt)}</span>` : ''}
    </div>
  </article>`;
}

async function toggleFavorite(id) {
  if (!state.user) return openAuth();
  if (!isPro()) {
    toast(t('detail.needSub'), 'error');
    return navigate('/pricing');
  }
  try {
    const res = await api(`/api/favorites/${id}`, { method: 'POST', body: {} });
    if (res.favorite) state.favorites.add(id); else state.favorites.delete(id);
    toast(res.favorite ? t('detail.favoriteAdded') : t('detail.favoriteRemoved'), 'success');
    if (state.route.path === '/favorites') renderFavorites();
    else if (state.route.path === '/app') loadFeed();
  } catch (err) { toast(err.message, 'error'); }
}

/* ===================================================================== */
/* Detail modal                                                           */
/* ===================================================================== */
async function openDetail(id) {
  openModal(`<div class="loading"><span class="spinner"></span>${t('common.loading')}</div>`, { wide: true });
  try {
    const data = await api(`/api/predictions/${id}`);
    const p = data.prediction;
    const ev = data.event;
    renderDetail(p, ev);
  } catch (err) {
    openModal(`<div class="empty-state"><div class="icon-badge warn">${ICONS.warning}</div><h3>${t('common.error')}</h3><p>${esc(err.message)}</p></div>`, { wide: true });
  }
}

function renderDetail(p, ev) {
  const meta = sportMeta(p.sportId);
  const finished = p.status === 'won' || p.status === 'lost';
  const fav = p.favorite || state.favorites.has(p.id);
  const signals = ev?.signals;
  const locked = p.locked;

  const head = `<div class="detail-head">
    <div class="detail-league">${sportIcon(p.sportId, 13)} ${esc(p.leagueName)} · ${whenLabel(p.startsAt)}</div>
    <div class="detail-teams">
      <div><div class="detail-team">${esc(p.home)}</div></div>
      <div class="detail-vs">${finished && p.scoreHome != null ? `${p.scoreHome}:${p.scoreAway}` : 'VS'}</div>
      <div style="text-align:right"><div class="detail-team">${esc(p.away)}</div></div>
    </div>
  </div>`;

  if (locked) {
    openModal(`
      ${head}
      <div class="prob-panel" style="border-color:rgba(251,191,36,.25);background:rgba(251,191,36,.06)">
        <div class="ring locked" style="--pct:60"><span>${ICONS.lock}</span></div>
        <div class="prob-info">
          <div class="prob-pick">${t('detail.lockedTitle')}</div>
          <div class="prob-sub">${t('detail.lockedSub')}</div>
        </div>
      </div>
      <div class="detail-actions">
        <button class="btn btn-primary btn-block" data-nav="/pricing">${t('detail.goPricing')}</button>
      </div>
      <div class="disclaimer-inline">${ICONS.warning} <span>${t('detail.disclaimer')}</span></div>
    `, { wide: true, onMount: (root) => { bindNav(root); qsa('[data-close-modal]', root).forEach((b) => b.addEventListener('click', closeModal)); } });
    return;
  }

  const reasonHtml = (p.reasoning || []).map((r) => {
    let params = r.params || {};
    if (r.key === 'rating' && !params.favored) params = { ...params, favored: p.pick?.includes('away') ? p.away : p.home };
    const txt = t(`reason.${r.key}`, params);
    return `<li>${esc(txt)}</li>`;
  }).join('');

  const sourcesHtml = (p.sources || []).map((s) => `
    <a class="source-item" href="${esc(s.url || '#')}" target="_blank" rel="noopener">
      <span class="src-name">${ICONS.globe}<span>${esc(t(`source.${s.key}`) || s.name)}</span></span>
      <span class="src-time">${timeAgo(s.fetchedAt)}</span>
    </a>`).join('');

  const formHtml = signals ? `
    <div class="form-row"><span class="team">${esc(p.home)}</span><span class="form-dots">${signals.formHome.map((r) => `<span class="form-dot ${r}">${r}</span>`).join('')}</span></div>
    <div class="form-row"><span class="team">${esc(p.away)}</span><span class="form-dots">${signals.formAway.map((r) => `<span class="form-dot ${r}">${r}</span>`).join('')}</span></div>` : '';

  openModal(`
    <div class="modal-head">
      <div>
        <h3>${t('detail.title')}</h3>
        <p>${t('detail.model')} · ${esc(p.modelVersion || 'edge-model')} · ${t('detail.updated', { time: timeAgo(p.generatedAt) })}</p>
      </div>
      <button class="modal-close" data-close-modal>×</button>
    </div>
    ${head}
    ${finished ? `<div style="display:flex;gap:8px;margin-bottom:12px">
      <span class="badge ${p.status === 'won' ? 'badge-win' : 'badge-loss'}">${p.status === 'won' ? ICONS.check + ' ' + t('result.won') : ICONS.close + ' ' + t('result.lost')}</span>
      <span class="badge">${t('detail.score')}: ${p.scoreHome}:${p.scoreAway}</span>
    </div>` : ''}
    <div class="prob-panel">
      <div class="ring" style="--pct:${p.probability}"><span>${Math.round(p.probability)}%</span></div>
      <div class="prob-info">
        <div class="prob-pick">${esc(pickLabel(p))}</div>
        <div class="prob-sub">${t(`market.${p.market}`)} · ${t(`confidence.${p.confidence}`)} ${t('confidence.label').toLowerCase()}</div>
      </div>
      <div style="text-align:right">
        <div class="muted" style="font-size:10px;text-transform:uppercase;letter-spacing:.08em">${t('feed.odds')}</div>
        <div class="mono" style="font-size:20px;font-weight:700">${formatOdds(p.bookOdds)}</div>
      </div>
    </div>
    <div class="detail-stats">
      <div class="detail-stat"><span>${t('detail.probability')}</span><strong>${p.probability}%</strong></div>
      <div class="detail-stat"><span>${t('detail.fairOdds')}</span><strong>${formatOdds(p.fairOdds)}</strong></div>
      <div class="detail-stat"><span>${t('detail.value')}</span><strong style="color:${(p.value || 0) > 0 ? 'var(--win)' : 'var(--muted)'}">${(p.value || 0) > 0 ? '+' : ''}${p.value || 0}%</strong></div>
    </div>
    <div class="detail-section">
      <h4>${t('detail.reasoning')}</h4>
      <ul class="reason-list">${reasonHtml}</ul>
    </div>
    ${formHtml ? `<div class="detail-section"><h4>${t('detail.form')}</h4>${formHtml}
      <div class="pick-meta" style="margin-top:8px">
        ${signals.h2h ? `<span>${t('detail.h2h')}: <b>${signals.h2h.home}:${signals.h2h.away}</b></span>` : ''}
        <span>${t('detail.dataPoints', { n: signals.dataPoints })}</span>
      </div>
    </div>` : ''}
    <div class="detail-section">
      <h4>${t('detail.sources')}</h4>
      <div class="source-list">${sourcesHtml}</div>
    </div>
    <div class="disclaimer-inline">${ICONS.warning} <span>${t('detail.disclaimer')}</span></div>
    <div class="detail-actions">
      <div class="detail-actions">
        <button class="btn ${fav ? 'btn-success' : 'btn-ghost'}" data-detail-fav="${p.id}">${fav ? ICONS.starFill : ICONS.star} ${fav ? t('detail.inFav') : t('detail.addFav')}</button>
        <button class="btn btn-ghost" data-ex="${p.id}" data-home="${esc(p.home)}" data-away="${esc(p.away)}" data-odds="${p.bookOdds}" data-prob="${p.probability}" data-sport="${p.sportId}" data-close-modal="1">${ICONS.layers} ${t('express.add')}</button>
      </div>
    </div>
  `, {
    wide: true,
    onMount: (root) => {
      qsa('[data-close-modal]', root).forEach((b) => b.addEventListener('click', closeModal));
      const favBtn = qs('[data-detail-fav]', root);
      if (favBtn) favBtn.addEventListener('click', async () => {
        await toggleFavorite(p.id);
        const isFavNow = state.favorites.has(p.id);
        favBtn.className = `btn ${isFavNow ? 'btn-success' : 'btn-ghost'} btn-block`;
        favBtn.innerHTML = `${isFavNow ? ICONS.starFill : ICONS.star} ${isFavNow ? t('detail.inFav') : t('detail.addFav')}`;
      });
    },
  });
}

/* ===================================================================== */
/* Favorites                                                              */
/* ===================================================================== */
async function renderFavorites() {
  appShell('/favorites', `<div id="fav-list"><div class="loading"><span class="spinner"></span>${t('common.loading')}</div></div>`, t('fav.title'), t('fav.sub'));
  try {
    const data = await api('/api/favorites');
    const items = data.items || [];
    const list = qs('#fav-list');
    if (!items.length) {
      list.innerHTML = `<div class="empty-state"><div class="icon-badge">${ICONS.starFill}</div><h3>${t('feed.emptyFav')}</h3><p>${t('feed.emptyFavSub')}</p><button class="btn btn-primary" data-nav="/app" style="margin-top:16px">${t('nav.feed')}</button></div>`;
      bindNav(list);
      return;
    }
    const upcoming = items.filter((p) => p.status === 'pending');
    const done = items.filter((p) => p.status !== 'pending');
    list.innerHTML = `
      ${upcoming.length ? `<h3 style="font-size:13px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em;margin-bottom:12px">${t('feed.tabUpcoming')} · ${upcoming.length}</h3>
      <div class="pick-grid">${upcoming.map((p) => pickCard(p)).join('')}</div>` : ''}
      ${done.length ? `<h3 style="font-size:13px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em;margin:26px 0 12px">${t('feed.tabFinished')} · ${done.length}</h3>
      <div class="pick-grid">${done.map((p) => pickCard(p)).join('')}</div>` : ''}
      <div class="disclaimer-inline" style="margin-top:20px">${ICONS.bell} <span>${t('fav.sub')} · ${t('detail.disclaimer')}</span></div>`;
    qsa('[data-pick]', list).forEach((el) => el.addEventListener('click', (e) => {
      if (e.target.closest('[data-fav]') || e.target.closest('[data-ex]')) return;
      openDetail(el.dataset.pick);
    }));
    qsa('[data-fav]', list).forEach((el) => el.addEventListener('click', async (e) => {
      e.stopPropagation();
      await toggleFavorite(el.dataset.fav);
    }));
  } catch (err) {
    qs('#fav-list').innerHTML = `<div class="empty-state"><div class="icon-badge warn">${ICONS.warning}</div><h3>${t('common.error')}</h3><p>${esc(err.message)}</p></div>`;
  }
}

/* ===================================================================== */
/* Results                                                                */
/* ===================================================================== */
async function renderResults() {
  appShell('/results', `<div class="loading"><span class="spinner"></span>${t('common.loading')}</div>`, t('result.title'), t('result.sub'));
  try {
    const data = await api('/api/results');
    const stats = data.stats || {};
    const items = data.items || [];
    const body = qs('.app-body');
    const bySport = Object.entries(stats.bySport || {}).sort((a, b) => b[1].total - a[1].total);
    body.innerHTML = `
      <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr)">
        <div class="kpi"><div class="k-label">${t('result.accuracy')}</div><div class="k-value" style="color:var(--teal)">${stats.accuracy || 0}%</div><div class="k-delta">${stats.won || 0} / ${stats.total || 0}</div></div>
        <div class="kpi"><div class="k-label">${t('result.checked')}</div><div class="k-value">${stats.total || 0}</div><div class="k-delta muted">${t('result.thisWeek')}: ${stats.last7?.total || 0}</div></div>
        <div class="kpi"><div class="k-label">${t('result.thisWeek')}</div><div class="k-value">${stats.last7?.accuracy || 0}%</div><div class="k-delta muted">${t('feed.updated')} ${fmtDateTime(new Date().toISOString())}</div></div>
      </div>
      <div class="chart-card">
        <div class="chart-head"><h3>${t('admin.bySport')}</h3><span class="muted" style="font-size:11px">${stats.total || 0} ${t('result.checked').toLowerCase()}</span></div>
        <div class="sport-bars">
          ${bySport.map(([id, v]) => `<div class="bar-row">
            <span class="bar-label">${sportIcon(id, 14)} ${esc(sportName(sportMeta(id)))}</span>
            <span class="bar-track"><i class="bar-fill" style="width:${v.accuracy}%"></i></span>
            <span class="bar-value">${v.accuracy}%</span>
          </div>`).join('') || `<p class="muted" style="font-size:12px">${t('admin.noData')}</p>`}
        </div>
      </div>
      ${items.length
        ? `<div class="pick-grid">${items.map((p) => pickCard({ ...p, status: p.status })).join('')}</div>`
        : `<div class="empty-state"><div class="icon-badge">${ICONS.chart}</div><h3>${t('result.empty')}</h3><p>${t('result.emptySub')}</p></div>`}
      <div class="disclaimer-inline" style="margin-top:20px">${ICONS.warning} <span>${t('detail.disclaimer')}</span></div>`;
    qsa('[data-pick]', body).forEach((el) => el.addEventListener('click', (e) => {
      if (e.target.closest('[data-fav]') || e.target.closest('[data-ex]')) return;
      openDetail(el.dataset.pick);
    }));
  } catch (err) {
    qs('.app-body').innerHTML = `<div class="empty-state"><div class="icon-badge warn">${ICONS.warning}</div><h3>${t('common.error')}</h3><p>${esc(err.message)}</p></div>`;
  }
}

/* ===================================================================== */
/* Pricing                                                                */
/* ===================================================================== */
function quotePreview(planKey, provider) {
  const plan = state.plans.find((p) => p.key === planKey) || state.plans[0];
  const prov = state.providers.find((p) => p.id === provider) || state.providers[0];
  if (!plan || !prov) return { base: 0, total: 0, currency: 'RUB' };
  const isRub = prov.currency === 'RUB';
  const base = isRub ? plan.priceRub : plan.priceUsd;
  let total = base;
  const promo = state.pricing.promo;
  if (promo) {
    if (promo.type === 'percent') total = base * (1 - promo.value / 100);
    if (promo.type === 'fixed') total = Math.max(0, base - (isRub ? promo.value : 0));
  }
  return { base, total: Math.round(total * 100) / 100, currency: prov.currency, isRub };
}

function renderPricingPage() {
  const s = state.subscription;
  const planKey = state.pricing.plan;
  const provider = state.pricing.provider;
  const q = quotePreview(planKey, provider);
  const fmt = (v, cur) => (cur === 'RUB' ? `${Math.round(v)} ₽` : `$${formatUsd(v)}`);

  const content = `
    ${s ? `<div class="profile-card" style="margin-bottom:16px">
      <h3>${ICONS.card} ${t('pricing.current')}</h3>
      <div class="kv"><span>${t('pricing.current')}</span><b>${s.active ? (s.plan === 'trial' ? t('pricing.trial') : t('pricing.current')) : t('pricing.expired')}</b></div>
      <div class="kv"><span>${t('profile.subscription')}</span><b>${s.proUntil ? fmtDate(s.proUntil) : '—'}</b></div>
      <div class="kv"><span>${t('pricing.daysLeft', { days: s.daysLeft })}</span><b>${s.active ? ICONS.check : '—'}</b></div>
    </div>` : ''}
    <div class="checkout-grid">
      <div class="profile-card">
        <h3>${t('pricing.choosePlan')}</h3>
        <div class="plan-list">
          ${state.plans.map((p) => {
            const isRub = (state.providers.find((x) => x.id === provider) || {}).currency !== 'USD';
            const price = isRub ? `${p.priceRub} ₽` : `$${formatUsd(p.priceUsd)}`;
            return `<div class="plan-row ${p.key === planKey ? 'on' : ''}" data-plan-row="${p.key}">
              <span class="radio"></span>
              <span>
                <span class="plan-days">${p.days === 1 ? t('pricing.oneDay') : t('pricing.days', { n: p.days })}</span>
                ${p.popular ? `<span class="plan-badge" style="margin-left:6px">${t('pricing.popular')}</span>` : ''}
              </span>
              <span class="plan-price"><strong>${price}</strong><small>${isRub ? p.perDayRub + ' ₽' : '$' + formatUsd(p.perDayUsd)}${t('common.perDay')}</small></span>
            </div>`;
          }).join('')}
        </div>
        <h3 style="margin-top:22px">${t('pricing.provider')}</h3>
        <div class="provider-grid">
          ${state.providers.map((p) => `<div class="provider-row ${p.id === provider ? 'on' : ''}" data-provider="${p.id}">
            <span class="provider-logo ${p.tag}">${p.name.slice(0, 2).toUpperCase()}</span>
            <span class="provider-name">${p.name}<small>${p.tag === 'crypto' ? t('pricing.crypto') : t('pricing.fiat')} · ${p.asset}</small></span>
            <span class="provider-tag">${p.configured ? 'live' : 'demo'}</span>
          </div>`).join('')}
        </div>
        <div class="summary-box">
          <div class="summary-line"><span>${t('pricing.choosePlan').replace('1. ', '')}</span><span>${q.isRub ? q.base + ' ₽' : '$' + formatUsd(q.base)}</span></div>
          ${state.pricing.promo ? `<div class="summary-line"><span>${t('pricing.discount')} · ${esc(state.pricing.promo.code)}</span><span class="disc">−${q.isRub ? Math.round(q.base - q.total) + ' ₽' : '$' + formatUsd(q.base - q.total)}</span></div>` : ''}
          <div class="summary-line total"><span>${t('pricing.total')}</span><span>${fmt(q.total, q.currency)}</span></div>
          <div class="promo-row">
            <input class="input" id="promo-input" placeholder="${t('pricing.promoPlaceholder')}" value="${esc(state.pricing.promo?.code || '')}" />
            <button class="btn btn-ghost" id="promo-apply">${t('pricing.apply')}</button>
          </div>
        </div>
        <button class="btn btn-primary btn-block btn-lg" id="pay-btn" style="margin-top:14px">${q.total <= 0 ? t('pricing.payFree') : t('pricing.pay', { amount: fmt(q.total, q.currency) })}</button>
        <p class="demo-note" style="margin-top:10px">${t('pricing.secureNote')}</p>
        ${state.providers.every((p) => !p.configured) ? `<p class="demo-note" style="margin-top:6px">${t('pricing.demoNotice')}</p>` : ''}
        <p class="demo-note">${t('pricing.havePromo')}</p>
      </div>
      <div>
        <div class="profile-card">
          <h3>${ICONS.shield} SportSignal</h3>
          <div class="kv"><span>${t('landing.stat1')}</span><b>${state.stats.accuracy || 0}%</b></div>
          <div class="kv"><span>${t('landing.stat2')}</span><b>${state.stats.checked || 0}</b></div>
          <div class="kv"><span>${t('landing.stat3')}</span><b>${state.sports.length}</b></div>
          <div class="kv"><span>${t('feed.pickOfDay')}</span><b>${state.samples?.pickOfDay ? ICONS.check : '—'}</b></div>
        </div>
        <div class="profile-card" style="margin-top:16px">
          <h3>${ICONS.gift} ${t('profile.promos')}</h3>
          <p class="muted" style="font-size:12px;margin-bottom:12px">START7 · ${t('pricing.freeDays')}</p>
          <div class="promo-row">
            <input class="input" id="free-promo-input" placeholder="${t('profile.promoPlaceholder')}" />
            <button class="btn btn-ghost" id="free-promo-btn">${t('profile.redeem')}</button>
          </div>
        </div>
        <div class="disclaimer-inline" style="margin-top:16px">${ICONS.warning} <span>${t('detail.disclaimer')}</span></div>
      </div>
    </div>`;
  appShell('/pricing', content, t('pricing.title'), t('pricing.sub'));
  const body = qs('.app-body');

  qsa('[data-plan-row]', body).forEach((row) => row.addEventListener('click', () => {
    state.pricing.plan = row.dataset.planRow;
    renderPricingPage();
  }));
  qsa('[data-provider]', body).forEach((row) => row.addEventListener('click', () => {
    state.pricing.provider = row.dataset.provider;
    renderPricingPage();
  }));
  qs('#promo-apply')?.addEventListener('click', async () => {
    const code = qs('#promo-input').value.trim();
    if (!code) { state.pricing.promo = null; return renderPricingPage(); }
    if (!state.user) return openAuth();
    try {
      const res = await api('/api/promo/validate', { method: 'POST', body: { code } });
      if (!res.ok) { toast(res.error || t('pricing.promoBad'), 'error'); return; }
      if (res.promo.type === 'days') {
        const redeemed = await api('/api/promo/redeem', { method: 'POST', body: { code } });
        toast(t('profile.promoSuccess', { days: redeemed.days }), 'success');
        await refreshBoot();
        return;
      }
      state.pricing.promo = res.promo;
      toast(t('pricing.promoOk', { value: res.promo.type === 'percent' ? `−${res.promo.value}%` : `−${res.promo.value} ₽` }), 'success');
      renderPricingPage();
    } catch (err) { toast(err.message, 'error'); }
  });
  qs('#free-promo-btn')?.addEventListener('click', async () => {
    const code = qs('#free-promo-input').value.trim();
    if (!code) return;
    try {
      const res = await api('/api/promo/redeem', { method: 'POST', body: { code } });
      toast(t('profile.promoSuccess', { days: res.days }), 'success');
      await refreshBoot();
    } catch (err) { toast(err.message, 'error'); }
  });
  qs('#pay-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await api('/api/billing/invoice', {
        method: 'POST',
        body: { planKey: state.pricing.plan, provider: state.pricing.provider, promoCode: state.pricing.promo?.code || null },
      });
      if (res.free) {
        toast(t('pricing.paySuccess'), 'success');
        await refreshBoot();
        navigate('/app');
        return;
      }
      if (res.payment.mode === 'demo') navigate(`/pay/${res.payment.id}`);
      else window.location.href = res.payment.payUrl;
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });
}


/* ===================================================================== */
/* Private chat                                                           */
/* ===================================================================== */
async function renderChat() {
  appShell('/chat', `<div class="loading"><span class="spinner"></span>${t('common.loading')}</div>`, t('chat.title'), t('chat.sub'));
  const body = qs('.app-body');
  try {
    const data = await api('/api/chat');
    Object.assign(state.chat, {
      plans: data.plans,
      access: data.access,
      invite: data.invite,
      configured: data.configured,
      loaded: true,
    });
    if (!state.chat.plans.some((p) => p.key === state.chat.plan)) state.chat.plan = state.chat.plans[0]?.key;
    paintChat();
  } catch (err) {
    body.innerHTML = `<div class="empty-state"><div class="icon-badge warn">${ICONS.warning}</div><h3>${t('common.error')}</h3><p>${esc(err.message)}</p></div>`;
  }
}

function chatAccessCard() {
  const a = state.chat.access;
  const invite = state.chat.invite;
  if (!a?.active) {
    return `<div class="chat-access off">
      <div class="chat-access-ic">${ICONS.lock}</div>
      <div>
        <h3>${t('chat.noAccessTitle')}</h3>
        <p class="muted">${t('chat.noAccessSub')}</p>
      </div>
    </div>`;
  }
  return `<div class="chat-access on">
    <div class="chat-access-head">
      <div class="chat-access-ic">${ICONS.bubble}</div>
      <div>
        <h3>${t('chat.accessOn')}</h3>
        <p class="muted">${a.forever ? t('chat.forever') : t('chat.until', { date: fmtDate(a.until) })}</p>
      </div>
      <span class="badge badge-teal">${ICONS.check} ${t('chat.active')}</span>
    </div>
    ${invite ? `<div class="invite-box">
      <div class="invite-head">${ICONS.key} <b>${t('chat.inviteTitle')}</b><span class="badge">${t('chat.singleUse')}</span></div>
      <div class="invite-link">
        <input readonly value="${esc(invite.link)}" />
        <button class="btn btn-primary btn-sm" data-copy-invite>${ICONS.copy} ${t('common.copy')}</button>
      </div>
      <p class="muted small">${t('chat.inviteNote')}</p>
      ${invite.demo ? `<p class="demo-note">${t('chat.demoInvite')}</p>` : ''}
      <button class="btn btn-ghost btn-sm" data-new-invite>${ICONS.refresh} ${t('chat.newInvite')}</button>
    </div>` : `<button class="btn btn-primary" data-new-invite>${ICONS.key} ${t('chat.getInvite')}</button>`}
  </div>`;
}

function paintChat() {
  const body = qs('.app-body');
  const plans = state.chat.plans;
  const plan = plans.find((p) => p.key === state.chat.plan) || plans[0];
  body.innerHTML = `
    <div class="chat-hero">
      <div>
        <span class="kicker">${ICONS.lock} ${t('chat.kicker')}</span>
        <h2>${t('chat.heroTitle')}</h2>
        <p>${t('chat.heroSub')}</p>
        <div class="chat-hero-points">
          <span>${ICONS.checkCircle} ${t('chat.point1')}</span>
          <span>${ICONS.checkCircle} ${t('chat.point2')}</span>
          <span>${ICONS.checkCircle} ${t('chat.point3')}</span>
        </div>
      </div>
      <div class="chat-hero-icon">${ICONS.bubble}</div>
    </div>
    ${chatAccessCard()}
    <div class="section-head split" style="margin-top:30px">
      <div><span class="kicker">${t('chat.plansKicker')}</span><h2>${t('chat.plansTitle')}</h2></div>
      <div class="currency-toggle">
        <button class="currency-btn ${state.currency === 'RUB' ? 'active' : ''}" data-chat-currency="RUB">₽ RUB</button>
        <button class="currency-btn ${state.currency === 'USD' ? 'active' : ''}" data-chat-currency="USD">$ USD</button>
      </div>
    </div>
    <div class="chat-plans">
      ${plans.map((p) => `<article class="chat-plan ${p.key === plan.key ? 'active' : ''} ${p.popular ? 'popular' : ''}" data-chat-plan="${p.key}">
        ${p.popular ? `<span class="badge badge-teal plan-flag">${t('pricing.popular')}</span>` : ''}
        <div class="chat-plan-name">${p.forever ? t('chat.planForever') : t('chat.planDays', { n: p.days })}</div>
        <div class="chat-plan-price">${money(p.priceRub, p.priceUsd)}</div>
        <div class="chat-plan-per">${p.forever ? t('chat.once') : t('chat.perDay', { price: money(p.perDayRub, p.perDayUsd) })}</div>
        <ul class="chat-plan-list">
          <li>${ICONS.check} ${t('chat.featureFeed')}</li>
          <li>${ICONS.check} ${t('chat.featureInvite')}</li>
          <li>${ICONS.check} ${t('chat.featureResults')}</li>
        </ul>
      </article>`).join('')}
    </div>
    <div class="checkout-card">
      <div class="checkout-row">
        <div>
          <div class="muted small">${t('chat.selected')}</div>
          <strong>${plan.forever ? t('chat.planForever') : t('chat.planDays', { n: plan.days })} · ${money(plan.priceRub, plan.priceUsd)}</strong>
        </div>
        <div class="promo-box">
          <input id="chat-promo" placeholder="${t('pricing.promoPlaceholder')}" value="${esc(state.chat.promo || '')}" />
          <button class="btn btn-ghost btn-sm" id="chat-promo-apply">${t('pricing.apply')}</button>
        </div>
      </div>
      <div class="provider-row">
        ${state.providers.map((p) => `<button class="provider-btn ${state.chat.provider === p.id ? 'active' : ''}" data-chat-provider="${p.id}">
          <b>${esc(p.name)}</b><small>${p.currency === 'RUB' ? 'RUB' : p.asset}${p.configured ? '' : ' · demo'}</small>
        </button>`).join('')}
      </div>
      <button class="btn btn-primary btn-block btn-lg" id="chat-buy">${ICONS.card} ${t('chat.buy')} · ${money(plan.priceRub, plan.priceUsd)}</button>
      <p class="muted small" style="margin-top:10px">${t('pricing.secureNote')}</p>
    </div>
    <div class="chat-info-grid">
      <div class="card">
        <h3 class="h-with-ic">${ICONS.megaphone} ${t('chat.insideTitle')}</h3>
        <ul class="check-list">
          <li>${t('chat.inside1')}</li>
          <li>${t('chat.inside2')}</li>
          <li>${t('chat.inside3')}</li>
          <li>${t('chat.inside4')}</li>
        </ul>
      </div>
      <div class="card">
        <h3 class="h-with-ic">${ICONS.info} ${t('chat.rulesTitle')}</h3>
        <ul class="check-list">
          <li>${t('chat.rule1')}</li>
          <li>${t('chat.rule2')}</li>
          <li>${t('chat.rule3')}</li>
        </ul>
        <div class="disclaimer-inline" style="margin-top:14px">${ICONS.warning} <span>${t('detail.disclaimer')}</span></div>
      </div>
    </div>`;

  qsa('[data-chat-plan]', body).forEach((el) => el.addEventListener('click', () => {
    state.chat.plan = el.dataset.chatPlan;
    paintChat();
  }));
  qsa('[data-chat-currency]', body).forEach((el) => el.addEventListener('click', () => {
    state.currency = el.dataset.chatCurrency;
    try { localStorage.setItem('ss_currency', state.currency); } catch {}
    paintChat();
  }));
  qsa('[data-chat-provider]', body).forEach((el) => el.addEventListener('click', () => {
    state.chat.provider = el.dataset.chatProvider;
    paintChat();
  }));
  const promoApply = qs('#chat-promo-apply', body);
  if (promoApply) promoApply.addEventListener('click', async () => {
    const code = qs('#chat-promo', body).value.trim();
    if (!code) { state.chat.promo = null; return paintChat(); }
    try {
      const res = await api('/api/promo/validate', { method: 'POST', body: { code } });
      state.chat.promo = res.promo.code;
      toast(t('pricing.promoApplied', { code: res.promo.code }), 'success');
    } catch (err) {
      state.chat.promo = null;
      toast(err.message, 'error');
    }
    paintChat();
  });
  const buy = qs('#chat-buy', body);
  if (buy) buy.addEventListener('click', async () => {
    buy.disabled = true;
    try {
      const res = await api('/api/chat/invoice', {
        method: 'POST',
        body: { planKey: plan.key, provider: state.chat.provider, promoCode: state.chat.promo },
      });
      if (res.free) {
        state.chat.access = res.access;
        state.chat.invite = res.invite;
        toast(t('chat.activated'), 'success');
        paintChat();
        return;
      }
      navigate(`/pay/${res.payment.id}`);
    } catch (err) {
      toast(err.message, 'error');
      buy.disabled = false;
    }
  });
  const copyBtn = qs('[data-copy-invite]', body);
  if (copyBtn) copyBtn.addEventListener('click', () => copyText(state.chat.invite?.link || ''));
  const newInvite = qs('[data-new-invite]', body);
  if (newInvite) newInvite.addEventListener('click', async () => {
    newInvite.disabled = true;
    try {
      const res = await api('/api/chat/invite', { method: 'POST', body: {} });
      state.chat.invite = res.invite;
      state.chat.access = res.access;
      toast(t('chat.inviteCreated'), 'success');
      paintChat();
    } catch (err) {
      toast(err.message, 'error');
      newInvite.disabled = false;
    }
  });
}

/* ===================================================================== */
/* Combined predictions page                                              */
/* ===================================================================== */
async function renderExpress(focusId) {
  appShell('/express', `<div class="loading"><span class="spinner"></span>${t('common.loading')}</div>`, t('express.title'), t('express.sub'));
  const body = qs('.app-body');
  try {
    const data = await api('/api/express');
    state.express.list = data.items;
    state.express.stats = data.stats;
    state.express.maxLegs = data.maxLegs || 5;
    state.express.loaded = true;
    paintExpress(focusId);
  } catch (err) {
    body.innerHTML = `<div class="empty-state"><div class="icon-badge warn">${ICONS.warning}</div><h3>${t('common.error')}</h3><p>${esc(err.message)}</p></div>`;
  }
}

function couponCard(coupon, focus) {
  const statusMap = {
    pending: { cls: '', label: t('express.pending'), ic: ICONS.clock },
    won: { cls: 'badge-win', label: t('result.won'), ic: ICONS.checkCircle },
    lost: { cls: 'badge-loss', label: t('result.lost'), ic: ICONS.xCircle },
  };
  const st = statusMap[coupon.status] || statusMap.pending;
  return `<article class="coupon ${focus ? 'focus' : ''}" data-coupon="${coupon.id}">
    <div class="coupon-head">
      <div class="coupon-title">
        <span class="coupon-ic">${ICONS.layers}</span>
        <div>
          <b>${t('express.coupon', { n: coupon.legs.length })}</b>
          <div class="muted small">${fmtDateTime(coupon.createdAt)}</div>
        </div>
      </div>
      <div class="coupon-right">
        <span class="badge ${st.cls}">${st.ic} ${st.label}</span>
        <div class="coupon-odds"><small>${t('express.odds')}</small><b>${Number(coupon.odds).toFixed(2)}</b></div>
      </div>
    </div>
    <div class="coupon-legs">
      ${coupon.legs.map((leg) => {
        const legIc = leg.status === 'won' ? ICONS.checkCircle : leg.status === 'lost' ? ICONS.xCircle : ICONS.clock;
        const legCls = leg.status === 'won' ? 'won' : leg.status === 'lost' ? 'lost' : '';
        return `<div class="leg ${legCls}">
          <span class="leg-ic">${legIc}</span>
          <span class="leg-sport">${sportIcon(leg.sportId, 14)}</span>
          <div class="leg-main">
            <b>${esc(leg.home)} — ${esc(leg.away)}</b>
            <small>${esc(leg.leagueName)} · ${pickLabel(leg)} · ${fmtDateTime(leg.startsAt)}</small>
          </div>
          <div class="leg-right">
            ${leg.scoreHome != null ? `<span class="leg-score">${leg.scoreHome}:${leg.scoreAway}</span>` : ''}
            <span class="leg-odds">${Number(leg.bookOdds).toFixed(2)}</span>
          </div>
        </div>`;
      }).join('')}
    </div>
    <div class="coupon-foot">
      <span class="muted small">${t('express.probability')}: <b>${coupon.probability}%</b></span>
      ${coupon.status === 'pending'
        ? `<button class="btn btn-ghost btn-sm" data-del-coupon="${coupon.id}">${ICONS.trash} ${t('common.delete')}</button>`
        : `<span class="muted small">${coupon.settledAt ? fmtDateTime(coupon.settledAt) : ''}</span>`}
    </div>
  </article>`;
}

function paintExpress(focusId) {
  const body = qs('.app-body');
  const st = state.express.stats || { total: 0, pending: 0, won: 0, lost: 0, accuracy: 0 };
  const list = state.express.list || [];
  const sel = Object.values(state.express.items);
  const totals = expressTotals(sel);
  body.innerHTML = `
    <div class="kpi-grid kpi-grid-3">
      <div class="kpi"><div class="k-label">${t('express.total')}</div><div class="k-value">${st.total}</div></div>
      <div class="kpi"><div class="k-label">${t('express.pending')}</div><div class="k-value">${st.pending}</div></div>
      <div class="kpi"><div class="k-label">${t('express.accuracy')}</div><div class="k-value">${st.accuracy}%</div><div class="k-delta">${st.won} / ${st.total}</div></div>
    </div>
    ${sel.length ? `<div class="card builder-card">
      <div class="builder-head">
        <h3 class="h-with-ic">${ICONS.layers} ${t('express.builder')}</h3>
        <div class="builder-totals"><span>${t('express.odds')} <b>${totals.odds.toFixed(2)}</b></span><span>${t('express.probability')} <b>${totals.probability}%</b></span></div>
      </div>
      <div class="builder-list">
        ${sel.map((i) => `<div class="builder-leg">
          <span>${sportIcon(i.sportId, 14)}</span>
          <b>${esc(i.home)} — ${esc(i.away)}</b>
          <span class="leg-odds">${Number(i.bookOdds).toFixed(2)}</span>
          <button class="icon-btn" data-ex="${i.id}" data-home="${esc(i.home)}" data-away="${esc(i.away)}" data-odds="${i.bookOdds}" data-prob="${i.probability}" data-sport="${i.sportId}" title="${t('express.clear')}">${ICONS.close}</button>
        </div>`).join('')}
      </div>
      <div class="builder-actions">
        <button class="btn btn-primary" id="builder-create">${ICONS.layers} ${t('express.build')}</button>
        <button class="btn btn-ghost" id="builder-reset">${t('express.clear')}</button>
      </div>
      <p class="muted small">${t('express.hint')}</p>
    </div>` : ''}
    <div class="section-head split" style="margin-top:26px">
      <div><span class="kicker">${ICONS.layers} ${t('express.mine')}</span><h2>${t('express.history')}</h2></div>
      <button class="btn btn-ghost" data-nav="/app">${t('nav.feed')} ${ICONS.arrow}</button>
    </div>
    ${list.length
      ? `<div class="coupon-list">${list.map((c) => couponCard(c, c.id === focusId)).join('')}</div>`
      : `<div class="empty-state"><div class="icon-badge">${ICONS.layers}</div><h3>${t('express.empty')}</h3><p>${t('express.emptySub')}</p><button class="btn btn-primary" data-nav="/app" style="margin-top:16px">${t('express.goBuild')}</button></div>`}`;

  qs('#builder-reset', body)?.addEventListener('click', () => {
    state.express.items = {};
    saveExpressSelection();
    paintExpress(focusId);
  });
  qs('#builder-create', body)?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await api('/api/express', { method: 'POST', body: { ids: Object.keys(state.express.items) } });
      state.express.items = {};
      saveExpressSelection();
      state.express.list = [res.express, ...state.express.list];
      state.express.stats = res.stats;
      toast(t('express.created'), 'success');
      paintExpress(res.express.id);
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });
  qsa('[data-del-coupon]', body).forEach((el) => el.addEventListener('click', async () => {
    try {
      await api(`/api/express/${el.dataset.delCoupon}`, { method: 'DELETE', body: {} });
      state.express.list = state.express.list.filter((c) => c.id !== el.dataset.delCoupon);
      toast(t('express.deleted'), 'success');
      paintExpress(focusId);
    } catch (err) {
      toast(err.message, 'error');
    }
  }));
  if (focusId) {
    const el = qs(`[data-coupon="${focusId}"]`, body);
    if (el) {
      try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch {}
    }
  }
}

/* ===================================================================== */
/* Payment page                                                           */
/* ===================================================================== */
async function renderPayPage(paymentId) {
  const app = qs('#app');
  if (!state.user) {
    app.innerHTML = `<div class="empty-state" style="margin-top:60px"><div class="icon-badge">${ICONS.lock}</div><h3>${t('error.auth')}</h3><button class="btn btn-primary" data-login style="margin-top:14px">${t('nav.login')}</button></div>`;
    qsa('[data-login]').forEach((b) => b.addEventListener('click', openAuth));
    return;
  }
  app.innerHTML = `<div class="pay-page"><div class="loading"><span class="spinner"></span>${t('common.loading')}</div></div>`;
  try {
    const { payment, invite } = await api(`/api/billing/payment/${paymentId}`);
    const isChat = (payment.kind || 'app') === 'chat';
    const plan = isChat
      ? (state.chat.plans.length ? state.chat.plans : state.boot?.chatPlans || []).find((p) => p.key === payment.planKey)
      : state.plans.find((p) => p.key === payment.planKey);
    if (isChat && invite) state.chat.invite = invite;
    const amount = payment.currency === 'RUB' ? `${payment.amountRub} ₽` : `$${formatUsd(payment.amountUsd)}`;
    const paid = payment.status === 'paid';
    const backTo = isChat ? '/chat' : '/pricing';
    app.innerHTML = `<div class="pay-page">
      <button class="btn btn-ghost btn-sm" data-nav="${backTo}" style="margin-bottom:16px">${ICONS.arrowLeft} ${t('common.back')}</button>
      <div class="pay-card">
        ${paid ? `
          <div style="text-align:center;padding:16px 0">
            <div class="success-mark">${ICONS.checkCircle}</div>
            <h2 style="margin-top:12px">${isChat ? t('pay.chatSuccessTitle') : t('pay.successTitle')}</h2>
            <p class="muted" style="font-size:13px;margin-top:8px">${isChat
              ? t('pay.chatSuccessSub')
              : t('pay.successSub', { date: fmtDate(state.subscription?.proUntil) })}</p>
            ${isChat && (state.chat.invite || invite) ? `<div class="invite-box" style="margin-top:18px;text-align:left">
              <div class="invite-head">${ICONS.key} <b>${t('chat.inviteTitle')}</b><span class="badge">${t('chat.singleUse')}</span></div>
              <div class="invite-link">
                <input readonly value="${esc((state.chat.invite || invite).link)}" />
                <button class="btn btn-primary btn-sm" data-copy-invite>${ICONS.copy} ${t('common.copy')}</button>
              </div>
              <p class="muted small">${t('chat.inviteNote')}</p>
              ${(state.chat.invite || invite).demo ? `<p class="demo-note">${t('chat.demoInvite')}</p>` : ''}
            </div>` : ''}
            <button class="btn btn-primary btn-block btn-lg" data-nav="${isChat ? '/chat' : '/app'}" style="margin-top:22px">${isChat ? t('chat.openChat') : t('pay.goApp')}</button>
          </div>` : `
          <h2>${t('pay.title')}</h2>
          <p class="muted" style="font-size:12.5px">${t('pay.sub')}</p>
          ${payment.mode === 'demo' ? `<span class="pay-badge-live">${ICONS.warning} DEMO MODE</span>` : `<span class="pay-badge-live" style="background:rgba(74,222,128,.1);color:#bbf7d0;border-color:rgba(74,222,128,.3)">${ICONS.lock} LIVE</span>`}
          <div class="pay-amount">${amount}</div>
          <div class="pay-line"><span>${t('pay.plan')}</span><b>${plan ? (plan.forever ? t('chat.planForever') : t('pricing.days', { n: plan.days })) : (payment.chatForever ? t('chat.planForever') : payment.days + ' ' + t('common.daysShort'))}</b></div>
          <div class="pay-line"><span>${t('pay.provider')}</span><b>${esc(payment.provider)}</b></div>
          <div class="pay-line"><span>${t('admin.mode')}</span><b>${payment.mode}</b></div>
          <div class="pay-line"><span>${t('admin.amountCol')}</span><b>${amount}</b></div>
          ${payment.mode === 'demo'
            ? `<button class="btn btn-primary btn-block btn-lg" id="demo-pay" style="margin-top:18px">${t('pay.demoPay')}</button>
               <p class="demo-note" style="margin-top:12px">${t('pay.demoNote')}</p>`
            : `<a class="btn btn-primary btn-block btn-lg" href="${esc(payment.payUrl)}" target="_blank" rel="noopener" style="margin-top:18px">${t('pay.payNow')}</a>
               <p class="demo-note" style="margin-top:12px">${t('pricing.secureNote')}</p>`}
        `}
      </div>
    </div>`;
    bindNav(app);
    qs('[data-copy-invite]', app)?.addEventListener('click', () => copyText((state.chat.invite || {}).link || ''));
    const demoBtn = qs('#demo-pay');
    if (demoBtn) demoBtn.addEventListener('click', async () => {
      demoBtn.disabled = true;
      try {
        const res = await api(`/api/billing/demo-pay/${paymentId}`, { method: 'POST', body: {} });
        if (res.invite) state.chat.invite = res.invite;
        await refreshBoot();
        toast(t('pricing.paySuccess'), 'success');
        renderPayPage(paymentId);
      } catch (err) {
        toast(err.message, 'error');
        demoBtn.disabled = false;
      }
    });
    if (!paid && payment.mode === 'demo') {
      // refresh subscription info after payment
      setTimeout(async () => {
        try {
          const res = await api(`/api/billing/payment/${paymentId}`);
          if (res.payment.status === 'paid') { await refreshBoot(); renderPayPage(paymentId); }
        } catch {}
      }, 1500);
    }
  } catch (err) {
    app.innerHTML = `<div class="pay-page"><div class="empty-state"><div class="icon-badge warn">${ICONS.warning}</div><h3>${t('pay.notFound')}</h3><p>${esc(err.message)}</p><button class="btn btn-ghost" data-nav="/pricing" style="margin-top:14px">${t('nav.pricing')}</button></div></div>`;
    bindNav(app);
  }
}

/* ===================================================================== */
/* Profile                                                                */
/* ===================================================================== */
async function renderProfile() {
  appShell('/profile', `<div class="loading"><span class="spinner"></span>${t('common.loading')}</div>`, t('profile.title'), '');
  try {
    const me = await api('/api/me');
    state.user = me.user;
    state.subscription = me.subscription;
    state.referral = me.referral;
    const s = me.subscription;
    const u = me.user;
    const ref = me.referral;
    const payments = await api('/api/billing/payments');
    const body = qs('.app-body');
    const periodDays = s.plan === 'trial' ? state.settings.trialDays || 3 : 30;
    const pct = s.active ? Math.max(4, Math.min(100, Math.round((s.daysLeft / periodDays) * 100))) : 0;

    body.innerHTML = `
      <div class="profile-grid">
        <div class="profile-card">
          <div class="profile-user">
            <div class="avatar">${avatarLetter(u.firstName)}</div>
            <div>
              <div class="name">${esc(u.firstName)} ${esc(u.lastName || '')}</div>
              <div class="handle">${u.username ? '@' + esc(u.username) : 'id ' + esc(u.telegramId)} · ${t('profile.memberSince', { date: fmtDate(u.createdAt) })}</div>
            </div>
          </div>
          <div class="kv"><span>${t('profile.mySports')}</span><b>${(u.sports || []).map((id) => sportEmoji(id)).join(' ') || '—'}</b></div>
          <div class="kv"><span>${t('admin.user')}</span><b>${esc(u.id.slice(0, 10))}</b></div>
          <div class="kv"><span>${t('profile.referral')}</span><b>${esc(u.refCode)}</b></div>
          <div style="display:flex;gap:8px;margin-top:16px">
            <button class="btn btn-ghost btn-sm" data-edit-sports>${t('profile.editSports')}</button>
            ${u.role === 'admin' ? `<button class="btn btn-ghost btn-sm" data-nav="/admin">${ICONS.shield} ${t('profile.admin')}</button>` : ''}
          </div>
        </div>

        <div class="profile-card">
          <h3>${ICONS.card} ${t('profile.subscription')}</h3>
          <div class="kv"><span>${t('pricing.current')}</span><b>${s.active ? (s.plan === 'trial' ? t('pricing.trial') : t('pricing.current')) : t('pricing.expired')}</b></div>
          <div class="kv"><span>${s.active ? t('pricing.activeUntil', { date: fmtDate(s.proUntil) }) : t('pricing.expired')}</span><b>${t('pricing.daysLeft', { days: s.daysLeft })}</b></div>
          <div class="sub-progress"><i style="width:${pct}%"></i></div>
          <div style="display:flex;gap:8px;margin-top:14px">
            <button class="btn btn-primary btn-sm" data-nav="/pricing">${t('pricing.buy')}</button>
            <button class="btn btn-ghost btn-sm" data-nav="/favorites">${t('nav.favorites')}</button>
          </div>
        </div>

        <div class="profile-card">
          <h3>${ICONS.gift} ${t('profile.referral')}</h3>
          <p class="muted" style="font-size:12px">${t('profile.referralDesc', { bonus: ref.bonusDays, pct: ref.revSharePct })}</p>
          <div class="ref-link" style="margin-top:12px">
            <code>${esc(refUrl(ref))}</code>
            <button class="tiny-btn" data-copy="${esc(refUrl(ref))}">${t('profile.copy')}</button>
          </div>
          <div class="ref-stats">
            <div class="ref-stat"><strong>${ref.invitedCount}</strong><span>${t('profile.invited')}</span></div>
            <div class="ref-stat"><strong>${ref.payingCount}</strong><span>${t('profile.paying')}</span></div>
            <div class="ref-stat"><strong>${ref.earnedDays}</strong><span>${t('profile.earnedDays')}</span></div>
          </div>
          ${ref.invited.length ? `<div style="margin-top:6px">${ref.invited.slice(0, 4).map((i) => `<div class="payment-item"><span class="p-dot">${ICONS.user}</span><div class="p-info"><b>${esc(i.firstName)}</b><small>${fmtDate(i.createdAt)}</small></div><span class="badge ${i.paying ? 'badge-win' : ''}" style="font-size:9px">${i.paying ? 'pay' : 'trial'}</span></div>`).join('')}</div>` : `<p class="muted" style="font-size:11.5px;margin-top:10px">${t('profile.noReferrals')}</p>`}
        </div>

        <div class="profile-card">
          <h3>${ICONS.star} ${t('profile.promos')}</h3>
          <div class="promo-row">
            <input class="input" id="profile-promo" placeholder="${t('profile.promoPlaceholder')}" />
            <button class="btn btn-ghost" id="profile-promo-btn">${t('profile.redeem')}</button>
          </div>
          <div class="kv" style="margin-top:12px"><span>START7</span><b>+7 ${t('common.daysShort')}</b></div>
          <div class="kv"><span>SALE30</span><b>−30%</b></div>
          <div class="kv"><span>HALF</span><b>−50%</b></div>
          <h3 style="margin-top:22px">${ICONS.bell} ${t('profile.notifications')}</h3>
          ${[['results', t('profile.notifResults')], ['daily', t('profile.notifDaily')], ['favorites', t('profile.notifFav')]].map(([key, label]) => `
            <div class="notif-row"><span>${label}</span><button class="switch ${u.notificationPrefs?.[key] !== false ? 'on' : ''}" data-pref="${key}"></button></div>`).join('')}
          <h3 style="margin-top:22px">${ICONS.globe} ${t('profile.language')}</h3>
          <div class="lang-row">${LANGS.map((l) => `<button class="chip-btn ${getLang() === l.code ? 'active' : ''}" data-lang="${l.code}"><span class="lang-code">${l.short}</span>${l.label}</button>`).join('')}</div>
        </div>

        <div class="profile-card" style="grid-column:1/-1">
          <h3>${ICONS.card} ${t('profile.payments')}</h3>
          ${(payments.items || []).length ? payments.items.map((p) => `
            <div class="payment-item">
              <span class="p-dot">${p.provider === 'platega' ? '₽' : '₿'}</span>
              <div class="p-info"><b>${p.days} ${t('common.daysShort')} · ${esc(p.provider)}</b><small>${fmtDateTime(p.createdAt)} · ${p.mode}</small></div>
              <span class="badge ${p.status === 'paid' ? 'badge-win' : 'badge-amber'}" style="font-size:9px">${p.status}</span>
              <span class="p-amount">${p.currency === 'RUB' ? p.amountRub + ' ₽' : '$' + formatUsd(p.amountUsd)}</span>
            </div>`).join('') : `<p class="muted" style="font-size:12px">${t('profile.paymentsEmpty')}</p>`}
        </div>
      </div>
      <div style="display:flex;justify-content:space-between;gap:12px;margin-top:18px;flex-wrap:wrap">
        <span class="muted" style="font-size:10.5px;max-width:520px">${t('footer.disclaimer')}</span>
        <button class="btn btn-danger btn-sm" data-logout>${ICONS.logout} ${t('profile.logout')}</button>
      </div>`;

    bindNav(body);
    bindLangButtons(body);
    qsa('[data-copy]', body).forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
    qsa('[data-pref]', body).forEach((sw) => sw.addEventListener('click', async () => {
      const key = sw.dataset.pref;
      const next = !sw.classList.contains('on');
      sw.classList.toggle('on', next);
      await api('/api/me', { method: 'PATCH', body: { notificationPrefs: { [key]: next } } });
    }));
    qsa('[data-logout]', body).forEach((b) => b.addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {});
      clearAuthToken();
      state.user = null;
      await refreshBoot();
      toast(t('auth.loggedOut'));
      navigate('/');
    }));
    qs('[data-edit-sports]', body)?.addEventListener('click', () => openOnboarding());
    qs('#profile-promo-btn', body)?.addEventListener('click', async () => {
      const code = qs('#profile-promo', body).value.trim();
      if (!code) return;
      try {
        const res = await api('/api/promo/redeem', { method: 'POST', body: { code } });
        toast(t('profile.promoSuccess', { days: res.days }), 'success');
        await refreshBoot();
      } catch (err) { toast(err.message, 'error'); }
    });
  } catch (err) {
    qs('.app-body').innerHTML = `<div class="empty-state"><div class="icon-badge warn">${ICONS.warning}</div><h3>${t('common.error')}</h3><p>${esc(err.message)}</p></div>`;
  }
}

function refUrl(ref) {
  return `${location.origin}/?ref=${encodeURIComponent(ref.code)}`;
}

function copyText(text) {
  navigator.clipboard?.writeText(text).then(
    () => toast(t('common.copied'), 'success'),
    () => toast(text, 'info'),
  );
}

/* ===================================================================== */
/* Admin                                                                  */
/* ===================================================================== */
function renderAdminPage() {
  if (state.user?.role !== 'admin') {
    appShell('/admin', `<div class="empty-state"><div class="icon-badge">${ICONS.lock}</div><h3>${t('admin.accessDenied')}</h3><button class="btn btn-ghost" data-nav="/app" style="margin-top:14px">${t('admin.backToApp')}</button></div>`, t('admin.title'), t('admin.sub'));
    return;
  }
  appShell('/admin', `<div id="admin-root"><div class="loading"><span class="spinner"></span>${t('common.loading')}</div></div>`, t('admin.title'), t('admin.sub'));
  renderAdmin({
    root: qs('#admin-root'),
    api,
    t,
    esc,
    state,
    toast,
    fmtDate,
    fmtDateTime,
    fmtTime,
    money,
    sportEmoji,
    sportMeta,
    sportName,
    pickLabel,
    confidenceLabel,
    navigate,
    bindNav,
    refreshBoot,
    currency: () => state.currency,
    icons: ICONS,
  });
}

/* ===================================================================== */
/* Notifications                                                          */
/* ===================================================================== */
async function renderNotifMenu(menu) {
  menu.innerHTML = `<div class="loading" style="padding:20px"><span class="spinner"></span></div>`;
  try {
    const data = await api('/api/notifications');
    state.notifications = data.items || [];
    state.unread = data.unread || 0;
    menu.innerHTML = `
      <div class="dropdown-head">
        <h4>${t('notif.title')} ${state.unread ? `<span class="badge badge-teal" style="font-size:9px">${state.unread} ${t('notif.new')}</span>` : ''}</h4>
        ${state.unread ? `<button class="tiny-btn" data-read-all>${t('notif.markRead')}</button>` : ''}
      </div>
      ${state.notifications.length ? state.notifications.map((n) => `
        <div class="notif-item ${n.read ? '' : 'unread'}">
          <div class="n-title">${notifIcon(n.type)} ${esc(n.title)}</div>
          <div class="n-body">${esc(n.body)}</div>
          <div class="n-time">${timeAgo(n.createdAt)}</div>
        </div>`).join('') : `<p class="muted" style="text-align:center;padding:24px;font-size:12px">${t('notif.empty')}</p>`}`;
    qs('[data-read-all]', menu)?.addEventListener('click', async (e) => {
      e.stopPropagation();
      await api('/api/notifications/read', { method: 'POST', body: {} });
      state.unread = 0;
      renderChrome();
    });
    const bell = qs('#notif-dropdown .bell-badge');
    if (bell) {
      if (state.unread > 0) bell.textContent = state.unread > 9 ? '9+' : String(state.unread);
      else bell.remove();
    }
  } catch (err) {
    menu.innerHTML = `<p class="muted" style="padding:16px;font-size:12px">${esc(err.message)}</p>`;
  }
}

/* ===================================================================== */
/* Global listeners & start                                               */
/* ===================================================================== */
document.addEventListener('click', (e) => {
  const copy = e.target.closest('[data-copy]');
  if (copy) {
    e.preventDefault();
    copyText(copy.dataset.copy);
  }
});

window.addEventListener('error', (e) => console.error('[app]', e.error || e.message));

boot();
