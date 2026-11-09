import { store, db, uid, nowIso, addAudit, track } from './store.js';
import { buildFixtures, analyze, settleEvent, settleWithScore, SPORTS } from './model.js';
import { SPORT_BY_ID, SPORT_LABELS } from './data.js';

let notifyFavorites = null;
export function setFavoriteNotifier(fn) {
  notifyFavorites = fn;
}

// Hooks let the server wire publishing/express logic in without circular imports.
let hooks = { onNewPredictions: null, onSettled: null };
export function setEventHooks(next) {
  hooks = { ...hooks, ...next };
}

const PRED_PREFIX = 'pred_';

export function seedData({ force = false } = {}) {
  const s = db();
  const now = Date.now();
  const today = new Date().toISOString().slice(0, 10);

  // prune very old finished events (keep ~14 days of history for charts)
  for (const [id, ev] of Object.entries(s.events)) {
    if (new Date(ev.startsAt).getTime() < now - 32 * 86400000) delete s.events[id];
  }

  const upcoming = Object.values(s.events).filter((e) => e.status !== 'finished');
  const needsSeed = force || s.meta.seededFor !== today || upcoming.length < 25;
  if (needsSeed) {
    const fixtures = buildFixtures({ days: 4, pastDays: 21, now });
    for (const ev of fixtures) {
      if (!s.events[ev.id]) {
        s.events[ev.id] = ev;
        track('event.created', { eventId: ev.id, sportId: ev.sportId, fake: false });
      }
    }
    s.meta.seededFor = today;
  }

  ensurePredictions();
  settleDue();
  store.saveNow();
  return { events: Object.keys(s.events).length };
}

export function ensurePredictions({ publish = true } = {}) {
  const s = db();
  const created = [];
  for (const ev of Object.values(s.events)) {
    const pid = PRED_PREFIX + ev.id;
    if (!s.predictions[pid]) {
      const p = analyze(ev);
      const pred = {
        id: pid,
        eventId: ev.id,
        sportId: ev.sportId,
        leagueId: ev.leagueId,
        leagueName: ev.leagueName,
        home: ev.home,
        away: ev.away,
        startsAt: ev.startsAt,
        durationMin: ev.durationMin,
        ...p,
        status: 'pending',
        scoreHome: null,
        scoreAway: null,
        settledAt: null,
        createdAt: nowIso(),
      };
      s.predictions[pid] = pred;
      ev.predictionId = pid;
      created.push(pred);
    } else if (ev.predictionId !== pid) {
      ev.predictionId = pid;
    }
  }

  if (publish && created.length && hooks.onNewPredictions) {
    const soon = created
      .filter((p) => new Date(p.startsAt).getTime() - Date.now() < 36 * 3600000)
      .sort((a, b) => b.probability - a.probability)
      .slice(0, 2);
    if (soon.length && Date.now() - (s.meta.lastPredictionPublish || 0) > 20 * 60000) {
      s.meta.lastPredictionPublish = Date.now();
      try {
        hooks.onNewPredictions(soon);
      } catch (err) {
        console.error('[events] publish hook:', err.message);
      }
    }
  }
  return created;
}

export function settleDue() {
  const s = db();
  let settledCount = 0;
  const now = Date.now();
  for (const ev of Object.values(s.events)) {
    if (ev.status === 'finished') continue;
    const starts = new Date(ev.startsAt).getTime();
    if (now < starts + ev.durationMin * 60000) continue;
    // Live events wait for the real score from the provider; the model is only
    // a fallback after a 6 hour grace period.
    if (ev.live && now < starts + ev.durationMin * 60000 + 6 * 3600000) continue;
    const pred = s.predictions[ev.predictionId || PRED_PREFIX + ev.id] || null;
    settleEvent(ev, pred);
    settledCount++;
    notifyFavoriteResults(ev, pred);
    if (hooks.onSettled) {
      try {
        hooks.onSettled(ev, pred);
      } catch (err) {
        console.error('[events] settle hook:', err.message);
      }
    }
    track('event.settled', { eventId: ev.id, status: pred?.status, by: ev.settledBy || 'model' });
  }
  if (settledCount) store.save();
  return settledCount;
}

export function settleLiveEvent(ev, pred, score) {
  if (!ev || !pred || ev.status === 'finished') return false;
  const res = settleWithScore(ev, pred, score);
  if (!res) return false;
  notifyFavoriteResults(ev, pred);
  if (hooks.onSettled) {
    try {
      hooks.onSettled(ev, pred);
    } catch (err) {
      console.error('[events] settle hook:', err.message);
    }
  }
  track('event.settled', { eventId: ev.id, status: pred.status, by: 'provider' });
  store.save();
  return true;
}

export function pendingLiveResults(limit = 8) {
  const now = Date.now();
  return Object.values(db().events)
    .filter((ev) => ev.live && ev.status !== 'finished' && ev.external)
    .filter((ev) => now > new Date(ev.startsAt).getTime() + ev.durationMin * 60000)
    .slice(0, limit);
}

function notifyFavoriteResults(ev, pred) {
  const s = db();
  const favs = s.favorites.filter((f) => f.predictionId === pred?.id && !f.notified);
  if (!favs.length) return;
  const resultText = `${ev.home} ${ev.scoreHome}:${ev.scoreAway} ${ev.away}`;
  for (const f of favs) {
    f.notified = true;
    const notif = {
      id: uid('ntf_'),
      userId: f.userId,
      type: 'result',
      title: 'Результат по избранному событию',
      body: `${resultText} · прогноз ${pred?.status === 'won' ? 'зашёл ✅' : 'не зашёл ❌'}`,
      meta: { eventId: ev.id, predictionId: pred?.id, status: pred?.status, scoreHome: ev.scoreHome, scoreAway: ev.scoreAway },
      createdAt: nowIso(),
      read: false,
    };
    s.notifications.unshift(notif);
    if (notifyFavorites) {
      try { notifyFavorites(notif, f.userId); } catch (err) { console.error('[notify]', err.message); }
    }
  }
  store.save();
}

export function favKey(userId, predictionId) {
  return `${userId}:${predictionId}`;
}

export function toggleFavorite(userId, predictionId) {
  const s = db();
  const idx = s.favorites.findIndex((f) => f.key === favKey(userId, predictionId));
  if (idx >= 0) {
    s.favorites.splice(idx, 1);
    store.save();
    return { favorite: false };
  }
  s.favorites.unshift({
    key: favKey(userId, predictionId),
    userId,
    predictionId,
    createdAt: nowIso(),
    notified: false,
  });
  store.save();
  return { favorite: true };
}

export function isFavorite(userId, predictionId) {
  return db().favorites.some((f) => f.key === favKey(userId, predictionId));
}

export function predictionStats() {
  const settled = Object.values(db().predictions).filter((p) => p.status === 'won' || p.status === 'lost');
  const won = settled.filter((p) => p.status === 'won').length;
  const bySport = {};
  let staked = 0;
  let profit = 0;
  for (const p of settled) {
    staked += 1;
    profit += p.status === 'won' ? (p.bookOdds - 1) : -1;
    const b = (bySport[p.sportId] ||= { total: 0, won: 0 });
    b.total++;
    if (p.status === 'won') b.won++;
  }
  const byConfidence = {};
  for (const p of settled) {
    const b = (byConfidence[p.confidence] ||= { total: 0, won: 0 });
    b.total++;
    if (p.status === 'won') b.won++;
  }
  const last7 = settled.filter((p) => p.settledAt && Date.now() - new Date(p.settledAt).getTime() < 7 * 86400000);
  return {
    total: settled.length,
    won,
    lost: settled.length - won,
    accuracy: settled.length ? Math.round((won / settled.length) * 1000) / 10 : 0,
    roi: staked ? Math.round((profit / staked) * 1000) / 10 : 0,
    profitUnits: Math.round(profit * 10) / 10,
    last7: {
      total: last7.length,
      accuracy: last7.length ? Math.round((last7.filter((p) => p.status === 'won').length / last7.length) * 1000) / 10 : 0,
    },
    bySport: Object.fromEntries(
      Object.entries(bySport).map(([k, v]) => [k, { ...v, accuracy: Math.round((v.won / v.total) * 1000) / 10 }]),
    ),
    byConfidence: Object.fromEntries(
      Object.entries(byConfidence).map(([k, v]) => [k, { ...v, accuracy: Math.round((v.won / v.total) * 1000) / 10 }]),
    ),
  };
}

export function sportCatalog() {
  return SPORTS.map((s) => ({
    id: s.id,
    type: s.type,
    emoji: s.emoji,
    accent: s.accent,
    sportLabel: SPORT_LABELS[s.id] || { ru: s.id, en: s.id },
    leagues: s.leagues.length,
    upcoming: Object.values(db().events).filter((e) => e.sportId === s.id && e.status !== 'finished').length,
  }));
}

export function getEventWithPrediction(eventId) {
  const s = db();
  const ev = s.events[eventId];
  if (!ev) return null;
  const pred = s.predictions[ev.predictionId || PRED_PREFIX + ev.id];
  return { event: ev, prediction: pred || null };
}

export function feed({ sportId = null, search = '', confidence = null, status = 'upcoming', limit = 60 } = {}) {
  const s = db();
  let list = Object.values(s.predictions).map((p) => {
    const ev = s.events[p.eventId];
    return { ...p, eventStatus: ev?.status || p.status, result: ev ? { home: ev.scoreHome, away: ev.scoreAway } : null };
  });

  if (status === 'upcoming') {
    list = list.filter((p) => p.status === 'pending' && new Date(p.startsAt).getTime() + p.durationMin * 60000 > Date.now());
    list.sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
  } else if (status === 'finished') {
    list = list.filter((p) => p.status === 'won' || p.status === 'lost');
    list.sort((a, b) => new Date(b.startsAt) - new Date(a.startsAt));
  }

  if (sportId) list = list.filter((p) => p.sportId === sportId);
  if (confidence) list = list.filter((p) => p.confidence === confidence);
  if (search) {
    const q = search.toLowerCase().trim();
    list = list.filter(
      (p) =>
        p.home.toLowerCase().includes(q) ||
        p.away.toLowerCase().includes(q) ||
        p.leagueName.toLowerCase().includes(q) ||
        (SPORT_BY_ID[p.sportId] && p.sportId.includes(q)),
    );
  }
  return list.slice(0, limit);
}

export function predictionById(id) {
  return db().predictions[id] || null;
}

export function pickOfTheDay() {
  const list = feed({ status: 'upcoming', limit: 40 });
  if (!list.length) return null;
  return [...list].sort((a, b) => b.probability - a.probability)[0];
}
