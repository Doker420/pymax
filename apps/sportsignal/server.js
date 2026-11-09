import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { store, db, uid, nowIso, userById, isPro, subscriptionInfo, publicUser, grantDays, revokePro, track } from './core/store.js';
import {
  createLoginToken, confirmLogin, createUser, destroySession, cookieSetHeader, cookieClearHeader,
  requireUser, requireAdmin, onboard, httpError, COOKIE, botUsername,
} from './core/auth.js';
import {
  seedData, ensurePredictions, settleDue, feed, predictionById, toggleFavorite, isFavorite,
  predictionStats, sportCatalog, pickOfTheDay, getEventWithPrediction, setFavoriteNotifier,
  setEventHooks, settleLiveEvent, pendingLiveResults,
} from './core/events.js';
import { analyze, settleEvent } from './core/model.js';
import { SPORT_BY_ID, SPORT_LABELS } from './core/data.js';
import { listPlans, quote, createInvoice, createChatInvoice, fulfillPayment, publicPayment, promoListForAdmin, createPromo, validatePromo, redeemDaysPromo, PROVIDERS, providerById, verifyPlategaSignature, publicBaseUrl } from './core/billing.js';
import {
  startBot, botStatus, notifyResult, sendTelegram, handleUpdate, escapeHtml,
  publishResult, publishPrediction, publishExpress, publicationFeed, publicationsStatus, sendChatInvite,
} from './core/bot.js';
import { fetchLiveEvents, resolveLiveResult, PROVIDERS as LIVE_PROVIDERS } from './core/live.js';
import {
  listChatPlans, chatAccess, createInvite as createChatInvite, publicInvite,
  activeInvite, chatStats, chatConfigured, chatTarget, getChatPlan,
} from './core/chat.js';
import { setExpressHook, buildExpress, listExpresses, expressById, deleteExpress, settleExpresses, expressStats, legState } from './core/express.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3000);

/* ------------------------------------------------------------------ */
/* bootstrap                                                          */
/* ------------------------------------------------------------------ */
store.load();
seedData();
seedAdminPromos();
setFavoriteNotifier((notification) => notifyResult(notification));
setEventHooks({
  onNewPredictions: (list) => {
    for (const p of list) publishPrediction(p);
  },
  onSettled: (ev, pred) => publishResult(pred, ev),
});
setExpressHook((express) => publishExpress(express));
startBot();
bootLive().catch((err) => console.warn('[live] initial sync failed:', err.message));

function seedAdminPromos() {
  const s = db();
  if (s.promos.length) return;
  createPromo({ code: 'START7', type: 'days', value: 7, maxUses: 250, perUser: 1, note: '7 дней бесплатно новым пользователям' });
  createPromo({ code: 'SALE30', type: 'percent', value: 30, maxUses: 1000, perUser: 3, note: 'Скидка 30% на любой тариф' });
  createPromo({ code: 'HALF', type: 'percent', value: 50, maxUses: 50, perUser: 1, note: 'Чёрная пятница' });
  createPromo({ code: 'FREE50', type: 'fixed', value: 50, maxUses: 200, perUser: 2, note: 'Скидка 50 ₽' });
}

/* ------------------------------------------------------------------ */
/* background jobs                                                    */
/* ------------------------------------------------------------------ */
let lastDigestDate = null;
let lastUpcomingCheck = 0;

let lastLiveRefresh = 0;
let lastResultSync = 0;

const ticker = setInterval(() => {
  try {
    settleDue();
    settleExpresses();
    if (Date.now() - lastResultSync > 10 * 60000) {
      lastResultSync = Date.now();
      syncLiveResults().catch((err) => console.warn('[live] result sync failed:', err.message));
    }
    if (Date.now() - lastLiveRefresh > 30 * 60000 && process.env.PREDICTIONS_SOURCE === 'live') {
      lastLiveRefresh = Date.now();
      bootLive().catch((err) => console.warn('[live] refresh failed:', err.message));
    }
    maybeDailyDigest();
    if (Date.now() - lastUpcomingCheck > 5 * 60000) {
      lastUpcomingCheck = Date.now();
      notifyUpcomingFavorites();
    }
  } catch (err) {
    console.error('[ticker]', err.message);
  }
}, 60000);
ticker.unref?.();

async function bootLive() {
  const s = db();
  s.sources = s.sources || {};
  if (process.env.PREDICTIONS_SOURCE !== 'live') {
    s.sources.mode = 'demo';
    return { skipped: true };
  }
  let result;
  try {
    result = await fetchLiveEvents({ days: 3 });
  } catch (err) {
    s.sources.espn = { ok: false, count: 0, error: err.message, at: nowIso() };
    store.saveNow();
    throw err;
  }
  const { events, errors, byProvider } = result;
  s.sources.mode = 'live';
  s.sources.espn = {
    ok: events.length > 0,
    count: byProvider?.espn || 0,
    pandascore: byProvider?.pandascore || 0,
    errors: errors.slice(0, 5),
    at: nowIso(),
  };
  if (!events.length) {
    s.sources.espn.error = errors.slice(0, 3).join(' · ') || 'no events';
    store.saveNow();
    console.warn('[live] no events received, keeping demo fixtures', errors.slice(0, 3));
    return { skipped: true, errors };
  }
  let added = 0;
  for (const ev of events) {
    if (!db().events[ev.id]) {
      db().events[ev.id] = ev;
      added++;
    }
  }
  // In live mode the feed must contain real matches only: drop upcoming
  // synthetic fixtures (finished ones stay as verified history).
  let removed = 0;
  for (const [id, ev] of Object.entries(db().events)) {
    if (ev.live || ev.status === 'finished') continue;
    const pred = db().predictions[ev.predictionId || `pred_${id}`];
    if (!pred || pred.status === 'pending') {
      if (pred) delete db().predictions[pred.id];
      delete db().events[id];
      removed++;
    }
  }
  ensurePredictions();
  settleDue();
  store.saveNow();
  console.log(`[live] +${added} events (ESPN ${byProvider?.espn || 0}, PandaScore ${byProvider?.pandascore || 0}), demo fixtures removed: ${removed}, ${errors.length} endpoint errors`);
  return { added, events: events.length };
}

async function syncLiveResults() {
  if (process.env.PREDICTIONS_SOURCE !== 'live') return;
  const s = db();
  const pending = pendingLiveResults(8);
  let settled = 0;
  for (const ev of pending) {
    const score = await resolveLiveResult(ev);
    if (!score) continue;
    const pred = s.predictions[ev.predictionId];
    if (settleLiveEvent(ev, pred, score)) settled++;
  }
  if (settled) {
    settleExpresses();
    store.saveNow();
    console.log(`[live] settled ${settled} events from provider scores`);
  }
  s.sources = s.sources || {};
  s.sources.resultsSync = { at: nowIso(), settled, pending: pending.length };
  store.save();
}

function notifyUpcomingFavorites() {
  const s = db();
  const soon = Date.now() + 75 * 60000;
  let changed = false;
  for (const f of s.favorites) {
    if (f.startNotified || f.notified) continue;
    const pred = s.predictions[f.predictionId];
    if (!pred) continue;
    const start = new Date(pred.startsAt).getTime();
    if (start > Date.now() && start < soon) {
      f.startNotified = true;
      s.notifications.unshift({
        id: uid('ntf_'),
        userId: f.userId,
        type: 'upcoming',
        title: 'Событие из избранного начинается',
        body: `${pred.home} — ${pred.away} стартует ${new Date(pred.startsAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`,
        meta: { eventId: pred.eventId, predictionId: pred.id },
        createdAt: nowIso(),
        read: false,
      });
      changed = true;
    }
  }
  if (changed) store.save();
}

function maybeDailyDigest() {
  const s = db();
  const today = new Date().toISOString().slice(0, 10);
  const hour = new Date().getHours();
  if (lastDigestDate === today || hour < 10 || hour > 21) return;
  lastDigestDate = today;
  if (!process.env.TELEGRAM_BOT_TOKEN) return;
  const pick = pickOfTheDay();
  if (!pick) return;
  const text = [
    '📊 <b>Прогноз дня</b>',
    '',
    `${escapeHtml(pick.home)} — ${escapeHtml(pick.away)}`,
    `${escapeHtml(pick.leagueName)} · ${new Date(pick.startsAt).toLocaleString('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}`,
    '',
    `Ставка модели: <b>${pick.pick === 'home' ? 'П1' : pick.pick === 'away' ? 'П2' : pick.pick === 'draw' ? 'X' : pick.pick === 'over' ? 'Больше' : 'Меньше'}${pick.line ? ` ${pick.line}` : ''}</b>`,
    `Вероятность: <b>${pick.probability}%</b> · коэффициент ${pick.bookOdds}`,
    '',
    '<i>Прогноз не является точным предсказанием результата.</i>',
  ].join('\n');
  for (const u of s.users) {
    if (!u.telegramId || u.demo || u.banned) continue;
    if (!isPro(u)) continue;
    if (u.notificationPrefs && u.notificationPrefs.daily === false) continue;
    sendTelegram(u.telegramId, text);
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                            */
/* ------------------------------------------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(httpError(413, 'payload_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({ body: {}, raw: '' });
      try {
        resolve({ body: JSON.parse(raw), raw });
      } catch {
        reject(httpError(400, 'invalid_json'));
      }
    });
    req.on('error', reject);
  });
}

function json(res, status, data, headers = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

function isProUser(user) {
  return Boolean(user && isPro(user) && !user.banned);
}

function serializePrediction(pred, { locked = false, favorite = false } = {}) {
  const base = {
    id: pred.id,
    eventId: pred.eventId,
    sportId: pred.sportId,
    leagueName: pred.leagueName,
    home: pred.home,
    away: pred.away,
    startsAt: pred.startsAt,
    durationMin: pred.durationMin,
    status: pred.status,
    locked,
    favorite,
    sportLabel: SPORT_LABELS[pred.sportId] || { ru: pred.sportId, en: pred.sportId },
  };
  if (locked) {
    return { ...base, teaser: true, confidence: pred.confidence, probabilityRange: pred.probability >= 65 ? '65-75' : '55-65' };
  }
  return {
    ...base,
    market: pred.market,
    pick: pred.pick,
    line: pred.line,
    probability: pred.probability,
    fairOdds: pred.fairOdds,
    bookOdds: pred.bookOdds,
    value: pred.value,
    confidence: pred.confidence,
    modelVersion: pred.modelVersion,
    reasoning: pred.reasoning,
    sources: pred.sources,
    generatedAt: pred.generatedAt,
    scoreHome: pred.scoreHome,
    scoreAway: pred.scoreAway,
    settledAt: pred.settledAt,
  };
}

function visibleFeed(user, opts) {
  const pro = isProUser(user);
  const list = feed(opts);
  const teaserIds = new Set(list.filter((p) => p.status === 'pending').slice(0, 2).map((p) => p.id));
  return list.map((p) => {
    const finished = p.status === 'won' || p.status === 'lost';
    const locked = !pro && !finished && !teaserIds.has(p.id);
    return serializePrediction(p, { locked, favorite: user ? isFavorite(user.id, p.id) : false });
  });
}

function adminOverview() {
  const s = db();
  const now = Date.now();
  const users = s.users;
  const payments = s.payments.filter((p) => p.status === 'paid');
  const revenue = payments.reduce((acc, p) => acc + (p.amountRub || 0), 0);
  const revenueUsd = payments.reduce((acc, p) => acc + (p.amountUsd || 0), 0);
  const dayKey = (d) => new Date(d).toISOString().slice(0, 10);
  const today = dayKey(now);

  const series = [];
  for (let i = 13; i >= 0; i--) {
    const d = dayKey(now - i * 86400000);
    const dayUsers = users.filter((u) => dayKey(u.createdAt) === d).length;
    const dayPayments = payments.filter((p) => p.paidAt && dayKey(p.paidAt) === d);
    const settled = Object.values(s.predictions).filter((p) => p.settledAt && dayKey(p.settledAt) === d);
    const won = settled.filter((p) => p.status === 'won').length;
    series.push({
      date: d,
      signups: dayUsers,
      revenue: Math.round(dayPayments.reduce((a, p) => a + p.amountRub, 0)),
      payments: dayPayments.length,
      predictions: settled.length,
      accuracy: settled.length ? Math.round((won / settled.length) * 100) : null,
    });
  }

  const referralCounts = {};
  for (const u of users) {
    if (u.referredByCode) referralCounts[u.referredByCode] = (referralCounts[u.referredByCode] || 0) + 1;
  }
  const topReferrers = Object.entries(referralCounts)
    .map(([code, count]) => {
      const u = users.find((x) => x.refCode === code);
      return { code, count, user: u ? publicUser(u) : null, earnedDays: (u?.referralEarnings || []).reduce((a, e) => a + e.days, 0) };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const stats = predictionStats();
  return {
    users: {
      total: users.length,
      newToday: users.filter((u) => dayKey(u.createdAt) === today).length,
      new7d: users.filter((u) => now - new Date(u.createdAt).getTime() < 7 * 86400000).length,
      activeSubs: users.filter((u) => isPro(u) && !u.banned).length,
      trial: users.filter((u) => isPro(u) && new Date(u.proUntil).getTime() <= new Date(u.trialEndsAt || 0).getTime()).length,
      banned: users.filter((u) => u.banned).length,
      demos: users.filter((u) => u.demo).length,
      conversion: users.length ? Math.round((payments.length / users.length) * 1000) / 10 : 0,
    },
    revenue: {
      totalRub: Math.round(revenue),
      totalUsd: Math.round(revenueUsd * 100) / 100,
      todayRub: Math.round(payments.filter((p) => p.paidAt && dayKey(p.paidAt) === today).reduce((a, p) => a + p.amountRub, 0)),
      last7Rub: Math.round(payments.filter((p) => now - new Date(p.paidAt).getTime() < 7 * 86400000).reduce((a, p) => a + p.amountRub, 0)),
      last30Rub: Math.round(payments.filter((p) => now - new Date(p.paidAt).getTime() < 30 * 86400000).reduce((a, p) => a + p.amountRub, 0)),
      arpu: users.length ? Math.round((revenue / users.length) * 10) / 10 : 0,
      avgCheck: payments.length ? Math.round(revenue / payments.length) : 0,
      byProvider: PROVIDERS.map((p) => ({
        provider: p.id,
        amountRub: Math.round(payments.filter((x) => x.provider === p.id).reduce((a, x) => a + x.amountRub, 0)),
        count: payments.filter((x) => x.provider === p.id).length,
      })),
    },
    chat: chatStats(),
    payments: {
      paid: payments.length,
      pending: s.payments.filter((p) => p.status === 'pending').length,
      demo: payments.filter((p) => p.mode === 'demo').length,
      live: payments.filter((p) => p.mode === 'live').length,
      chatRevenueRub: payments.filter((p) => p.kind === 'chat').reduce((sum, p) => sum + (p.amountRub || 0), 0),
      recent: s.payments.slice(0, 20).map((p) => ({
        ...publicPayment(p),
        user: publicUser(userById(p.userId)),
      })),
      byPlan: listPlans().map((plan) => ({
        key: plan.key,
        count: payments.filter((p) => p.planKey === plan.key).length,
        revenue: Math.round(payments.filter((p) => p.planKey === plan.key).reduce((a, p) => a + p.amountRub, 0)),
      })),
    },
    predictions: {
      ...stats,
      upcoming: Object.values(s.predictions).filter((p) => p.status === 'pending').length,
      total: Object.keys(s.predictions).length,
    },
    referrals: {
      total: users.filter((u) => u.referredByCode).length,
      earnedDays: users.reduce((a, u) => a + (u.referralEarnings || []).reduce((x, e) => x + e.days, 0), 0),
      topReferrers,
    },
    promos: {
      total: s.promos.length,
      redemptions: s.promos.reduce((a, p) => a + (p.uses || 0), 0),
    },
    series,
    providers: {
      cryptobot: Boolean(process.env.CRYPTOBOT_TOKEN),
      xrocket: Boolean(process.env.XROCKET_TOKEN),
      platega: Boolean(process.env.PLATEGA_MERCHANT_ID && process.env.PLATEGA_SECRET),
    },
    bot: botStatus(),
    servers: { now: new Date().toISOString(), source: process.env.PREDICTIONS_SOURCE || 'demo' },
  };
}

function requirePayableUser(ctx) {
  return requireUser(ctx);
}

/* ------------------------------------------------------------------ */
/* routes                                                             */
/* ------------------------------------------------------------------ */
const routes = [];
function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const regex = new RegExp(
    '^' +
      pattern
        .replace(/\/:([A-Za-z0-9_]+)/g, (_, k) => {
          keys.push(k);
          return '/([^/]+)';
        })
        .replace(/\//g, '\\/') +
      '$',
  );
  routes.push({ method, regex, keys, handler, opts });
}

const publicBootstrap = async (ctx) => {
  const s = db();
  const user = ctx.user;
  const stats = predictionStats();
  return {
    ok: true,
    app: {
      name: 'SportSignal',
      version: '1.0.0',
      botUsername: botUsername(),
      demoMode: !process.env.TELEGRAM_BOT_TOKEN,
      paymentsMode: process.env.CRYPTOBOT_TOKEN || process.env.PLATEGA_MERCHANT_ID ? 'live' : 'demo',
      source: process.env.PREDICTIONS_SOURCE || 'demo',
      publicUrl: publicBaseUrl(),
    },
    user: user ? publicUser(user) : null,
    subscription: user ? subscriptionInfo(user) : null,
    sports: sportCatalog(),
    plans: listPlans(),
    chatPlans: listChatPlans(),
    chat: {
      configured: chatConfigured(),
      chatId: chatTarget(),
    },
    providers: PROVIDERS.map((p) => ({ ...p, configured: Boolean(process.env[`${p.id.toUpperCase()}_TOKEN`]) || (p.id === 'platega' && Boolean(process.env.PLATEGA_MERCHANT_ID)) })),
    samples: (() => {
      const upcoming = feed({ status: 'upcoming', limit: 120 });
      const bySport = new Map();
      for (const p of [...upcoming].sort((a, b) => b.probability - a.probability)) {
        if (!bySport.has(p.sportId)) bySport.set(p.sportId, p);
      }
      const spot = [...bySport.values()].sort((a, b) => b.probability - a.probability).slice(0, 3);
      return {
        picks: spot.map((p) => serializePrediction(p, {})),
        pickOfDay: pickOfTheDay() ? serializePrediction(pickOfTheDay(), {}) : null,
        next: spot.slice(1).map((p) => ({
          id: p.id, sportId: p.sportId ?? p.id, home: p.home, away: p.away,
          leagueName: p.leagueName, startsAt: p.startsAt, probability: p.probability,
        })),
        events: upcoming.length,
      };
    })(),
    stats: {
      accuracy: stats.accuracy,
      total: stats.total,
      roi: stats.roi,
      last7: stats.last7,
      bySport: stats.bySport,
      checked: stats.total,
    },
    settings: {
      trialDays: s.settings.trialDays,
      referralBonusDays: s.settings.referralBonusDays,
      referralRevSharePct: s.settings.referralRevSharePct,
      supportUsername: process.env.SUPPORT_USERNAME || 'sportsignal_support',
    },
    unreadNotifications: user ? s.notifications.filter((n) => n.userId === user.id && !n.read).length : 0,
  };
};

route('GET', '/api/bootstrap', publicBootstrap);

route('GET', '/api/health', async () => ({ ok: true, uptime: process.uptime(), events: Object.keys(db().events).length }));

/* ---- auth ---- */
route('POST', '/api/auth/telegram/start', async (ctx) => {
  const refCode = (ctx.body.ref || '').toUpperCase() || null;
  const lang = ctx.body.lang || 'ru';
  const payload = createLoginToken({ refCode, lang });
  const entry = db().loginTokens[payload.token];
  return {
    ok: true,
    ...payload,
    demoMode: !process.env.TELEGRAM_BOT_TOKEN,
    refCode: entry.refCode,
  };
});

route('GET', '/api/auth/telegram/status', async (ctx) => {
  const s = db();
  const entry = s.loginTokens[ctx.query.token];
  if (!entry) throw httpError(404, 'login_token_not_found');
  if (entry.status === 'confirmed' && entry.sessionToken && s.sessions[entry.sessionToken]) {
    const user = userById(entry.userId);
    return {
      ok: true,
      status: 'confirmed',
      user: publicUser(user),
      sessionToken: entry.sessionToken,
      cookie: cookieSetHeader(entry.sessionToken),
    };
  }
  const expired = entry.expiresAt < Date.now();
  return { ok: true, status: expired ? 'expired' : 'pending', expiresAt: entry.expiresAt };
});

// Simulated Telegram confirmation (demo mode / local testing only)
route('POST', '/api/auth/telegram/simulate', async (ctx) => {
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.ALLOW_DEMO_LOGIN !== '1') {
    throw httpError(403, 'demo_login_disabled');
  }
  const { token: loginToken, name = 'Алекс' } = ctx.body;
  const { sessionToken, user } = confirmLogin(loginToken, { id: `demo_${Date.now()}`, first_name: name, username: 'demo_user' }, { demo: true });
  return { ok: true, user: publicUser(user), sessionToken, cookie: cookieSetHeader(sessionToken) };
});

route('POST', '/api/auth/demo', async (ctx) => {
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.ALLOW_DEMO_LOGIN !== '1') {
    throw httpError(403, 'demo_login_disabled');
  }
  const login = createLoginToken({ refCode: (ctx.body.ref || '').toUpperCase() || null, lang: ctx.body.lang || 'ru' });
  const { sessionToken, user } = confirmLogin(login.token, {
    id: `demo_${Date.now()}`,
    first_name: ctx.body.name || (ctx.body.admin ? 'Админ' : 'Демо'),
    username: ctx.body.admin ? 'admin' : 'demo_user',
  }, { demo: true, admin: Boolean(ctx.body.admin) });
  return { ok: true, user: publicUser(user), sessionToken, cookie: cookieSetHeader(sessionToken) };
});

route('POST', '/api/auth/logout', async (ctx) => {
  destroySession(ctx.sessionToken);
  return { ok: true, cookie: cookieClearHeader() };
});

/* ---- profile ---- */
route('GET', '/api/me', async (ctx) => {
  const user = requireUser(ctx);
  const s = db();
  return {
    ok: true,
    user: publicUser(user),
    subscription: subscriptionInfo(user),
    notifications: s.notifications.filter((n) => n.userId === user.id).slice(0, 30),
    favorites: s.favorites.filter((f) => f.userId === user.id).map((f) => f.predictionId),
    referral: referralSummary(user),
  };
});

function referralSummary(user) {
  const s = db();
  const invited = s.users.filter((u) => u.referredById === user.id);
  const earnings = (user.referralEarnings || []).reduce((a, e) => a + e.days, 0);
  return {
    code: user.refCode,
    link: `${publicBaseUrl()}/?ref=${user.refCode}`,
    invitedCount: invited.length,
    payingCount: invited.filter((u) => s.payments.some((p) => p.userId === u.id && p.status === 'paid')).length,
    earnedDays: earnings,
    earnedRub: Math.round((user.referralEarnings || []).reduce((a, e) => a + (e.amountRub || 0), 0)),
    bonusDays: s.settings.referralBonusDays,
    revSharePct: s.settings.referralRevSharePct,
    invited: invited.slice(0, 20).map((u) => ({
      firstName: u.firstName,
      username: u.username,
      createdAt: u.createdAt,
      paying: s.payments.some((p) => p.userId === u.id && p.status === 'paid'),
    })),
    earningsHistory: (user.referralEarnings || []).slice(-20).reverse(),
  };
}

route('GET', '/api/me/referral', async (ctx) => {
  const user = requireUser(ctx);
  return { ok: true, referral: referralSummary(user) };
});

route('POST', '/api/me/onboarding', async (ctx) => {
  const user = requireUser(ctx);
  onboard(user, { sports: ctx.body.sports, lang: ctx.body.lang });
  return { ok: true, user: publicUser(user), subscription: subscriptionInfo(user) };
});

route('PATCH', '/api/me', async (ctx) => {
  const user = requireUser(ctx);
  const { lang, sports, notificationPrefs, firstName } = ctx.body;
  if (lang && /^[a-z]{2}$/.test(lang)) user.lang = lang;
  if (Array.isArray(sports)) user.sports = sports.filter((x) => typeof x === 'string').slice(0, 20);
  if (notificationPrefs && typeof notificationPrefs === 'object') {
    user.notificationPrefs = { ...user.notificationPrefs, ...notificationPrefs };
  }
  if (firstName && String(firstName).trim().length <= 40) user.firstName = String(firstName).trim();
  store.save();
  return { ok: true, user: publicUser(user) };
});

/* ---- feed & predictions ---- */
route('GET', '/api/feed', async (ctx) => {
  const user = ctx.user;
  const items = visibleFeed(user, {
    sportId: ctx.query.sport || null,
    search: ctx.query.search || '',
    confidence: ctx.query.confidence || null,
    status: ctx.query.status === 'finished' ? 'finished' : 'upcoming',
    limit: Math.min(Number(ctx.query.limit) || 60, 120),
  });
  return { ok: true, items, pro: isProUser(user), pickOfTheDay: pickOfTheDay() ? serializePrediction(pickOfTheDay(), { locked: !isProUser(user) }) : null };
});

route('GET', '/api/predictions/:id', async (ctx) => {
  const pred = predictionById(ctx.params.id);
  if (!pred) throw httpError(404, 'prediction_not_found');
  const user = ctx.user;
  const pro = isProUser(user);
  const finished = pred.status === 'won' || pred.status === 'lost';
  const teaserIds = new Set(feed({ status: 'upcoming', limit: 2 }).map((p) => p.id));
  const locked = !pro && !finished && !teaserIds.has(pred.id);
  const ev = db().events[pred.eventId];
  return {
    ok: true,
    prediction: serializePrediction(pred, { locked, favorite: user ? isFavorite(user.id, pred.id) : false }),
    event: ev ? { id: ev.id, status: ev.status, scoreHome: ev.scoreHome, scoreAway: ev.scoreAway, startsAt: ev.startsAt, durationMin: ev.durationMin, signals: locked ? null : ev.signals } : null,
    locked,
  };
});

route('GET', '/api/pick-of-the-day', async (ctx) => {
  const pick = pickOfTheDay();
  if (!pick) return { ok: true, pick: null };
  return { ok: true, pick: serializePrediction(pick, { locked: !isProUser(ctx.user) }) };
});

route('POST', '/api/favorites/:id', async (ctx) => {
  const user = requireUser(ctx);
  const pred = predictionById(ctx.params.id);
  if (!pred) throw httpError(404, 'prediction_not_found');
  if (!isProUser(user)) throw httpError(402, 'subscription_required');
  const res = toggleFavorite(user.id, pred.id);
  track('favorite.toggled', { userId: user.id, predictionId: pred.id, favorite: res.favorite });
  return { ok: true, ...res };
});

route('GET', '/api/favorites', async (ctx) => {
  const user = requireUser(ctx);
  const s = db();
  const preds = s.favorites
    .filter((f) => f.userId === user.id)
    .map((f) => s.predictions[f.predictionId])
    .filter(Boolean)
    .map((p) => serializePrediction(p, { locked: !isProUser(user) && p.status === 'pending', favorite: true }));
  return { ok: true, items: preds };
});

/* ---- notifications ---- */
route('GET', '/api/notifications', async (ctx) => {
  const user = requireUser(ctx);
  const items = db().notifications.filter((n) => n.userId === user.id).slice(0, 50);
  return { ok: true, items, unread: items.filter((n) => !n.read).length };
});

route('POST', '/api/notifications/read', async (ctx) => {
  const user = requireUser(ctx);
  let count = 0;
  for (const n of db().notifications) {
    if (n.userId === user.id && !n.read) {
      n.read = true;
      count++;
    }
  }
  store.save();
  return { ok: true, count };
});

/* ---- billing ---- */
route('GET', '/api/plans', async () => ({ ok: true, plans: listPlans(), providers: PROVIDERS }));

route('POST', '/api/billing/quote', async (ctx) => {
  const user = requireUser(ctx);
  const q = quote({ planKey: ctx.body.planKey, provider: ctx.body.provider, promoCode: ctx.body.promoCode, user });
  return { ok: true, quote: q };
});

route('POST', '/api/billing/invoice', async (ctx) => {
  const user = requirePayableUser(ctx);
  const invoice = await createInvoice(user, {
    planKey: ctx.body.planKey,
    provider: ctx.body.provider,
    promoCode: ctx.body.promoCode || null,
  });
  track('billing.invoice_created', { userId: user.id, planKey: ctx.body.planKey, provider: ctx.body.provider, kind: ctx.body.kind || 'app' });
  if (invoice.free && invoice.invite) await deliverChatAccess(invoice.payment?.id, invoice);
  return { ok: true, ...invoice };
});

route('GET', '/api/billing/payments', async (ctx) => {
  const user = requireUser(ctx);
  return { ok: true, items: db().payments.filter((p) => p.userId === user.id).slice(0, 40).map(publicPayment) };
});

route('GET', '/api/billing/payment/:id', async (ctx) => {
  const user = requireUser(ctx);
  const p = db().payments.find((x) => x.id === ctx.params.id && x.userId === user.id);
  if (!p) throw httpError(404, 'payment_not_found');
  const invite = p.kind === 'chat' && p.status === 'paid' ? publicInvite(activeInvite(user)) : null;
  return { ok: true, payment: publicPayment(p), invite };
});

async function deliverChatAccess(paymentId, res) {
  const payment = db().payments.find((x) => x.id === paymentId);
  if (!payment || payment.kind !== 'chat') return null;
  const user = userById(payment.userId);
  let invite = res?.invite || null;
  if (!invite && user && chatAccess(user).active) invite = publicInvite(await createChatInvite(user));
  if (invite && user) await sendChatInvite(user, invite);
  return invite;
}

route('POST', '/api/billing/demo-pay/:id', async (ctx) => {
  const user = requireUser(ctx);
  const p = db().payments.find((x) => x.id === ctx.params.id && x.userId === user.id);
  if (!p) throw httpError(404, 'payment_not_found');
  if (p.mode !== 'demo') throw httpError(403, 'not_a_demo_payment');
  const res = await fulfillPayment(p.id, { demo: true });
  const invite = await deliverChatAccess(p.id, res);
  track('billing.demo_paid', { userId: user.id, paymentId: p.id, amountRub: p.amountRub, kind: p.kind || 'app' });
  const { adminNotify, ...safe } = res;
  return { ok: true, ...safe, invite, payment: publicPayment(db().payments.find((x) => x.id === p.id)) };
});

route('POST', '/api/promo/redeem', async (ctx) => {
  const user = requireUser(ctx);
  const res = redeemDaysPromo(user, ctx.body.code);
  return { ok: true, ...res, subscription: subscriptionInfo(user) };
});

route('POST', '/api/promo/validate', async (ctx) => {
  const user = requireUser(ctx);
  const promo = validatePromo(user, ctx.body.code);
  if (!promo.ok) return { ok: false, error: promo.message };
  return { ok: true, promo: { code: promo.promo.code, type: promo.promo.type, value: promo.promo.value } };
});


/* ---- private chat ---- */
route('GET', '/api/chat', async (ctx) => {
  const user = ctx.user;
  const access = user ? chatAccess(user) : null;
  const invite = user && access?.active ? publicInvite(activeInvite(user)) : null;
  return {
    ok: true,
    plans: listChatPlans(),
    access,
    invite,
    providers: PROVIDERS.map((p) => ({
      ...p,
      configured: Boolean(process.env[`${p.id.toUpperCase()}_TOKEN`]) || (p.id === 'platega' && Boolean(process.env.PLATEGA_MERCHANT_ID)),
    })),
    configured: chatConfigured(),
    chatId: chatTarget(),
    stats: { members: chatStats().members },
  };
});

route('POST', '/api/chat/invoice', async (ctx) => {
  const user = requireUser(ctx);
  const plan = getChatPlan(ctx.body?.planKey || 'chatMonth');
  const invoice = await createChatInvoice(user, {
    planKey: plan.key,
    provider: ctx.body?.provider,
    promoCode: ctx.body?.promoCode || null,
  });
  const invite = invoice.free ? invoice.invite : null;
  if (invite) await sendChatInvite(user, invite);
  track('chat.invoice_created', { userId: user.id, planKey: plan.key, provider: ctx.body?.provider });
  return { ok: true, ...invoice, access: chatAccess(user), invite };
});

route('POST', '/api/chat/invite', async (ctx) => {
  const user = requireUser(ctx);
  const invite = await createChatInvite(user);
  await sendChatInvite(user, invite);
  return { ok: true, invite: publicInvite(invite), access: chatAccess(user) };
});

route('GET', '/api/chat/invites', async (ctx) => {
  const user = requireUser(ctx);
  return {
    ok: true,
    items: (db().chatInvites || []).filter((i) => i.userId === user.id).slice(0, 10).map(publicInvite),
    access: chatAccess(user),
  };
});

/* ---- express (combined predictions) ---- */
route('GET', '/api/express', async (ctx) => {
  const user = requireUser(ctx);
  const items = listExpresses(user.id).map((ex) => ({ ...ex, legs: legState(ex) }));
  return { ok: true, items, stats: expressStats(user.id), maxLegs: 5 };
});

route('POST', '/api/express', async (ctx) => {
  const user = requireUser(ctx);
  const express = buildExpress(user, ctx.body?.ids || []);
  return { ok: true, express: { ...express, legs: legState(express) }, stats: expressStats(user.id) };
});

route('GET', '/api/express/:id', async (ctx) => {
  const user = requireUser(ctx);
  const express = expressById(user.id, ctx.params.id);
  return { ok: true, express: { ...express, legs: legState(express) } };
});

route('DELETE', '/api/express/:id', async (ctx) => {
  const user = requireUser(ctx);
  return { ok: true, ...deleteExpress(user.id, ctx.params.id) };
});

/* ---- webhooks ---- */
route('POST', '/api/webhooks/cryptobot', async (ctx) => {
  const secret = process.env.CRYPTOBOT_TOKEN;
  if (!secret) throw httpError(403, 'webhook_not_configured');
  const signature = ctx.req.headers['crypto-pay-api-signature'];
  if (secret && signature) {
    const crypto = await import('node:crypto');
    const secretHash = crypto.createHash('sha256').update(secret).digest();
    const check = crypto.createHmac('sha256', secretHash).update(ctx.raw).digest('hex');
    if (check !== signature) {
      track('webhook.bad_signature', { provider: 'cryptobot' });
      throw httpError(403, 'bad_signature');
    }
  }
  const payload = ctx.body?.payload;
  const invoiceId = ctx.body?.payload?.invoice_id || ctx.body?.payload?.payload;
  if (ctx.body?.update_type === 'invoice_paid') {
    const payment = db().payments.find((p) => p.id === (ctx.body.payload?.payload || '') || String(p.externalId) === String(ctx.body.payload?.invoice_id));
    if (payment) await fulfillPayment(payment.id, { externalId: String(ctx.body.payload?.invoice_id) });
  }
  return { ok: true };
});

route('POST', '/api/webhooks/xrocket', async (ctx) => {
  if (!process.env.XROCKET_TOKEN) throw httpError(403, 'webhook_not_configured');
  const type = ctx.body?.type;
  const payload = ctx.body?.data?.payload || ctx.body?.payload?.payload;
  if (type === 'invoicePaid' || ctx.body?.status === 'paid') {
    const payment = db().payments.find((p) => p.id === payload || String(p.externalId) === String(ctx.body?.data?.id));
    if (payment) await fulfillPayment(payment.id, { externalId: String(ctx.body?.data?.id || '') });
  }
  return { ok: true };
});

route('POST', '/api/webhooks/platega', async (ctx) => {
  if (!process.env.PLATEGA_SECRET) throw httpError(403, 'webhook_not_configured');
  if (!verifyPlategaSignature(ctx.raw, ctx.req.headers)) throw httpError(403, 'bad_signature');
  const id = ctx.body?.id || ctx.body?.payload;
  const status = ctx.body?.status;
  if (['CONFIRMED', 'SUCCESS', 'paid', 'confirmed'].includes(status)) {
    const payment = db().payments.find((p) => p.id === id || String(p.externalId) === String(ctx.body?.transactionId));
    if (payment) await fulfillPayment(payment.id, { externalId: String(ctx.body?.transactionId || '') });
  }
  return { ok: true };
});

route('POST', '/api/telegram/webhook/:secret', async (ctx) => {
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (expected && ctx.params.secret !== expected) throw httpError(403, 'bad_secret');
  await handleUpdate(ctx.body);
  return { ok: true };
});

/* ---- public stats ---- */
route('GET', '/api/stats', async () => {
  const stats = predictionStats();
  return { ok: true, stats };
});

route('GET', '/api/results', async (ctx) => {
  const list = feed({ status: 'finished', sportId: ctx.query.sport || null, limit: 40 });
  return {
    ok: true,
    items: list.map((p) => serializePrediction(p, { favorite: ctx.user ? isFavorite(ctx.user.id, p.id) : false })),
    stats: predictionStats(),
  };
});

/* ---- admin ---- */
route('GET', '/api/admin/overview', async (ctx) => {
  requireAdmin(ctx);
  return { ok: true, ...adminOverview() };
});

route('GET', '/api/admin/users', async (ctx) => {
  requireAdmin(ctx);
  const q = (ctx.query.search || '').toLowerCase();
  const page = Math.max(1, Number(ctx.query.page) || 1);
  const perPage = 25;
  let users = db().users;
  if (q) {
    users = users.filter((u) =>
      [u.firstName, u.username, u.telegramId, u.refCode, u.id].filter(Boolean).some((v) => String(v).toLowerCase().includes(q)),
    );
  }
  users = [...users].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const total = users.length;
  const slice = users.slice((page - 1) * perPage, page * perPage);
  return {
    ok: true,
    total,
    page,
    perPage,
    items: slice.map((u) => ({
      ...publicUser(u),
      pro: isPro(u),
      proUntil: u.proUntil,
      trialEndsAt: u.trialEndsAt,
      payments: db().payments.filter((p) => p.userId === u.id && p.status === 'paid').length,
      spentRub: db().payments.filter((p) => p.userId === u.id && p.status === 'paid').reduce((a, p) => a + p.amountRub, 0),
      invitedCount: db().users.filter((x) => x.referredById === u.id).length,
    })),
  };
});

route('PATCH', '/api/admin/users/:id', async (ctx) => {
  requireAdmin(ctx);
  const user = userById(ctx.params.id);
  if (!user) throw httpError(404, 'user_not_found');
  const { action, days } = ctx.body;
  if (action === 'grant_days') {
    grantDays(user, Math.min(Number(days) || 0, 365), 'admin_grant');
    db().notifications.unshift({ id: uid('ntf_'), userId: user.id, type: 'admin', title: 'Подписка продлена', body: `Администратор начислил ${days} дн. подписки.`, createdAt: nowIso(), read: false, meta: {} });
  } else if (action === 'revoke') {
    revokePro(user);
  } else if (action === 'ban') {
    user.banned = true;
  } else if (action === 'unban') {
    user.banned = false;
  } else if (action === 'make_admin') {
    user.role = 'admin';
  } else if (action === 'make_user') {
    user.role = 'user';
  } else {
    throw httpError(400, 'unknown_action');
  }
  track('admin.user_action', { adminId: ctx.user.id, userId: user.id, action, days });
  store.save();
  return { ok: true, user: { ...publicUser(user), pro: isPro(user), proUntil: user.proUntil } };
});

route('GET', '/api/admin/payments', async (ctx) => {
  requireAdmin(ctx);
  const status = ctx.query.status;
  let items = db().payments;
  if (status) items = items.filter((p) => p.status === status);
  return {
    ok: true,
    items: items.slice(0, 100).map((p) => ({ ...publicPayment(p), user: publicUser(userById(p.userId)) })),
  };
});

route('POST', '/api/admin/payments/:id/confirm', async (ctx) => {
  requireAdmin(ctx);
  const payment = db().payments.find((p) => p.id === ctx.params.id);
  if (!payment) throw httpError(404, 'payment_not_found');
  const res = await fulfillPayment(payment.id, { demo: false });
  track('admin.payment_confirmed', { adminId: ctx.user.id, paymentId: payment.id });
  return { ok: true, ...res };
});

route('GET', '/api/admin/promos', async (ctx) => {
  requireAdmin(ctx);
  return { ok: true, items: promoListForAdmin() };
});

route('POST', '/api/admin/promos', async (ctx) => {
  requireAdmin(ctx);
  const promo = createPromo(ctx.body);
  track('admin.promo_created', { adminId: ctx.user.id, code: promo.code });
  return { ok: true, promo };
});

route('PATCH', '/api/admin/promos/:id', async (ctx) => {
  requireAdmin(ctx);
  const promo = db().promos.find((p) => p.code === String(ctx.params.id).toUpperCase());
  if (!promo) throw httpError(404, 'promo_not_found');
  const { active, maxUses, value, expiresAt } = ctx.body;
  if (typeof active === 'boolean') promo.active = active;
  if (maxUses != null) promo.maxUses = Number(maxUses);
  if (value != null) promo.value = Number(value);
  if (expiresAt !== undefined) promo.expiresAt = expiresAt;
  store.save();
  return { ok: true, promo };
});

route('DELETE', '/api/admin/promos/:id', async (ctx) => {
  requireAdmin(ctx);
  const idx = db().promos.findIndex((p) => p.code === String(ctx.params.id).toUpperCase());
  if (idx < 0) throw httpError(404, 'promo_not_found');
  db().promos.splice(idx, 1);
  store.save();
  return { ok: true };
});

route('GET', '/api/admin/predictions', async (ctx) => {
  requireAdmin(ctx);
  const s = db();
  const status = ctx.query.status;
  let items = Object.values(s.predictions);
  if (status) items = items.filter((p) => p.status === status);
  items.sort((a, b) => new Date(b.startsAt) - new Date(a.startsAt));
  return {
    ok: true,
    stats: predictionStats(),
    items: items.slice(0, 100).map((p) => ({
      ...serializePrediction(p, {}),
      result: s.events[p.eventId] ? { home: s.events[p.eventId].scoreHome, away: s.events[p.eventId].scoreAway } : null,
    })),
  };
});

route('POST', '/api/admin/predictions/:id/settle', async (ctx) => {
  requireAdmin(ctx);
  const pred = predictionById(ctx.params.id);
  if (!pred) throw httpError(404, 'prediction_not_found');
  const ev = db().events[pred.eventId];
  if (!ev) throw httpError(404, 'event_not_found');
  if (ev.status === 'finished') throw httpError(409, 'already_settled');
  ev.startsAt = new Date(Date.now() - (ev.durationMin + 10) * 60000).toISOString();
  settleEvent(ev, pred);
  try {
    publishResult(pred, ev);
  } catch (err) {
    console.error('[publish]', err.message);
  }
  settleExpresses();
  track('admin.prediction_settled', { adminId: ctx.user.id, predictionId: pred.id });
  store.save();
  return { ok: true, prediction: serializePrediction(pred, {}) };
});

route('POST', '/api/admin/broadcast', async (ctx) => {
  requireAdmin(ctx);
  const text = String(ctx.body.text || '').slice(0, 1200);
  if (!text.trim()) throw httpError(400, 'empty_message');
  const s = db();
  let count = 0;
  for (const u of s.users) {
    if (u.banned) continue;
    s.notifications.unshift({
      id: uid('ntf_'),
      userId: u.id,
      type: 'broadcast',
      title: 'Сообщение от SportSignal',
      body: text,
      meta: {},
      createdAt: nowIso(),
      read: false,
    });
    if (u.telegramId && !u.demo) sendTelegram(u.telegramId, `📣 <b>SportSignal</b>\n\n${escapeHtml(text)}`);
    count++;
  }
  track('admin.broadcast', { adminId: ctx.user.id, count });
  store.save();
  return { ok: true, recipients: count };
});

route('GET', '/api/admin/referrals', async (ctx) => {
  requireAdmin(ctx);
  const s = db();
  const map = {};
  for (const u of s.users) {
    if (!u.referredById) continue;
    const inviter = userById(u.referredById);
    if (!inviter) continue;
    const entry = (map[inviter.id] ||= { user: publicUser(inviter), invited: [], earnedDays: 0, earnedRub: 0 });
    entry.invited.push(publicUser(u));
    const earn = (inviter.referralEarnings || []).filter((e) => e.userId === u.id);
    entry.earnedDays += earn.reduce((a, e) => a + e.days, 0);
    entry.earnedRub += earn.reduce((a, e) => a + (e.amountRub || 0), 0);
    entry.paying = entry.paying || s.payments.some((p) => p.userId === u.id && p.status === 'paid');
  }
  return { ok: true, items: Object.values(map).sort((a, b) => b.invited.length - a.invited.length) };
});

route('GET', '/api/admin/settings', async (ctx) => {
  requireAdmin(ctx);
  return {
    ok: true,
    settings: db().settings,
    env: {
      telegramBot: Boolean(process.env.TELEGRAM_BOT_TOKEN),
      cryptobot: Boolean(process.env.CRYPTOBOT_TOKEN),
      xrocket: Boolean(process.env.XROCKET_TOKEN),
      platega: Boolean(process.env.PLATEGA_MERCHANT_ID && process.env.PLATEGA_SECRET),
      publicUrl: publicBaseUrl(),
      source: process.env.PREDICTIONS_SOURCE || 'demo',
    },
    bot: botStatus(),
  };
});

route('PATCH', '/api/admin/settings', async (ctx) => {
  requireAdmin(ctx);
  const s = db();
  const { trialDays, referralBonusDays, referralRevSharePct, paymentsEnabled, prices } = ctx.body;
  if (trialDays != null) s.settings.trialDays = Math.max(0, Math.min(30, Number(trialDays)));
  if (referralBonusDays != null) s.settings.referralBonusDays = Math.max(0, Math.min(30, Number(referralBonusDays)));
  if (referralRevSharePct != null) s.settings.referralRevSharePct = Math.max(0, Math.min(50, Number(referralRevSharePct)));
  if (paymentsEnabled != null) s.settings.paymentsEnabled = Boolean(paymentsEnabled);
  const { chatPrices, telegramChannelId, telegramChatId, autoPublish } = ctx.body;
  if (telegramChannelId !== undefined) s.settings.telegramChannelId = String(telegramChannelId || '');
  if (telegramChatId !== undefined) s.settings.telegramChatId = String(telegramChatId || '');
  if (autoPublish && typeof autoPublish === 'object') {
    s.settings.autoPublish = {
      predictions: autoPublish.predictions !== false,
      results: autoPublish.results !== false,
    };
  }
  if (chatPrices && typeof chatPrices === 'object') {
    s.chatPlans = s.chatPlans || {};
    for (const key of ['chatDay', 'chatWeek', 'chatMonth', 'chatForever']) {
      const src = chatPrices[key];
      if (!src || !s.chatPlans[key]) continue;
      if (src.priceRub != null) s.chatPlans[key].priceRub = Math.max(1, Number(src.priceRub));
      if (src.priceUsd != null) s.chatPlans[key].priceUsd = Math.max(0.1, Number(src.priceUsd));
    }
  }
  if (prices && typeof prices === 'object') {
    for (const key of ['day', 'p3', 'p7', 'p30']) {
      if (!prices[key]) continue;
      const p = s.settings.prices[key];
      if (prices[key].priceRub != null) p.priceRub = Math.max(1, Number(prices[key].priceRub));
      if (prices[key].priceUsd != null) p.priceUsd = Math.max(0.1, Number(prices[key].priceUsd));
    }
  }
  track('admin.settings_updated', { adminId: ctx.user.id });
  store.save();
  return { ok: true, settings: s.settings };
});


/* ---- sources, publications, chat admin ---- */
route('GET', '/api/admin/sources', async (ctx) => {
  requireAdmin(ctx);
  const s = db();
  return {
    ok: true,
    mode: process.env.PREDICTIONS_SOURCE || 'demo',
    providers: LIVE_PROVIDERS,
    status: s.sources || {},
    configured: {
      espn: true,
      pandascore: Boolean(process.env.PANDASCORE_TOKEN),
    },
    counts: {
      liveEvents: Object.values(s.events).filter((e) => e.live).length,
      providerSettled: Object.values(s.predictions).filter((p) => p.settledBy === 'provider').length,
    },
  };
});

route('POST', '/api/admin/sources/sync', async (ctx) => {
  requireAdmin(ctx);
  const res = await bootLive();
  await syncLiveResults();
  return { ok: true, ...res, status: db().sources || {} };
});

route('GET', '/api/admin/publications', async (ctx) => {
  requireAdmin(ctx);
  return { ok: true, status: publicationsStatus(), items: publicationFeed(60) };
});

route('POST', '/api/admin/publications/test', async (ctx) => {
  requireAdmin(ctx);
  const target = ctx.body?.target === 'chat' ? 'chat' : 'channel';
  const text = `<b>SportSignal</b> · тестовое сообщение\n\nПубликации ${target === 'chat' ? 'прогнозов в закрытый чат' : 'результатов в канал'} настроены.\n\n<i>Прогнозы не являются точным предсказанием.</i>`;
  const chatId = target === 'channel'
    ? process.env.TELEGRAM_CHANNEL_ID || db().settings.telegramChannelId || null
    : chatTarget();
  if (!process.env.TELEGRAM_BOT_TOKEN || !chatId) {
    return { ok: false, error: 'not_configured', message: 'Нужен TELEGRAM_BOT_TOKEN и id канала/чата' };
  }
  const res = await sendTelegram(chatId, text);
  return { ok: !res?.error, result: res?.error ? { error: res.error } : { sent: true }, target };
});

route('GET', '/api/admin/chat', async (ctx) => {
  requireAdmin(ctx);
  return {
    ok: true,
    stats: chatStats(),
    plans: listChatPlans(),
    invites: (db().chatInvites || []).slice(0, 30).map((i) => ({ ...publicInvite(i), userId: i.userId })),
    payments: db().payments.filter((p) => p.kind === 'chat').slice(0, 30).map(publicPayment),
  };
});

route('POST', '/api/admin/seed', async (ctx) => {
  requireAdmin(ctx);
  seedData({ force: true });
  return { ok: true, events: Object.keys(db().events).length };
});

/* ------------------------------------------------------------------ */
/* server                                                             */
/* ------------------------------------------------------------------ */
const rateBuckets = new Map();
function rateLimit(key, limit, windowMs = 60000) {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start > windowMs) {
    bucket = { start: now, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count++;
  if (rateBuckets.size > 5000) {
    for (const [k, b] of rateBuckets) if (now - b.start > windowMs) rateBuckets.delete(k);
  }
  return bucket.count <= limit;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);
  const query = Object.fromEntries(url.searchParams.entries());

  // CORS for local tools (same-origin app does not need it)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS' });
    res.end();
    return;
  }

  if (!pathname.startsWith('/api/')) {
    return serveStatic(req, res, pathname);
  }

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
  const isLoginPolling = pathname === '/api/auth/telegram/status';
  const authLimit = isLoginPolling ? 150 : pathname.startsWith('/api/auth/') ? 20 : pathname.includes('/invoice') ? 12 : 300;
  const bucketName = isLoginPolling ? 'authstatus' : authLimit === 20 ? 'auth' : authLimit === 12 ? 'pay' : 'api';
  if (!rateLimit(`${ip}:${bucketName}`, authLimit)) {
    return json(res, 429, { ok: false, error: 'rate_limited', message: 'Слишком много запросов. Попробуйте через минуту.' });
  }

  const cookies = parseCookies(req);
  const headerToken = String(req.headers['x-session-token'] || req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const sessionToken = cookies[COOKIE] || headerToken || null;
  const user = sessionToken ? (db().sessions[sessionToken] ? userById(db().sessions[sessionToken].userId) : null) : null;

  const ctx = { req, res, query, params: {}, body: {}, raw: '', user, sessionToken, cookies };

  try {
    const candidates = routes.filter((r) => r.method === req.method && r.regex.test(pathname));
    if (!candidates.length) {
      const pathExists = routes.some((r) => r.regex.test(pathname));
      throw httpError(pathExists ? 405 : 404, pathExists ? 'method_not_allowed' : 'not_found');
    }
    const matched = candidates[0];
    const m = pathname.match(matched.regex);
    matched.keys.forEach((key, i) => { ctx.params[key] = m[i + 1]; });

    if (req.method !== 'GET' && req.method !== 'DELETE') {
      const parsed = await readBody(req);
      ctx.body = parsed.body || {};
      ctx.raw = parsed.raw;
    }

    const result = await matched.handler(ctx);
    const headers = {};
    if (result && result.cookie) {
      headers['Set-Cookie'] = result.cookie;
      delete result.cookie;
    }
    json(res, 200, result, headers);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[api]', req.method, pathname, err);
    json(res, status, { ok: false, error: err.code || 'server_error', message: err.message });
  }
});

function serveStatic(req, res, pathname) {
  let filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback (client-side routes such as /pay/:id, /app, /admin)
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }
  const ext = path.extname(filePath).toLowerCase();
  const data = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  ⚡ SportSignal running on http://0.0.0.0:${PORT}`);
  console.log(`  Режим Telegram: ${process.env.TELEGRAM_BOT_TOKEN ? 'бот подключён' : 'демо (ссылка имитируется)'}`);
  console.log(`  Приём платежей: ${process.env.CRYPTOBOT_TOKEN || process.env.PLATEGA_MERCHANT_ID ? 'live' : 'демо-касса'}`);
  console.log(`  Данных: ${Object.keys(db().events).length} событий, ${db().users.length} пользователей\n`);
});

process.on('SIGTERM', () => {
  store.saveNow();
  server.close(() => process.exit(0));
});
