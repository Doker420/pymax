// Combined predictions ("экспресс"): 2–5 events in one coupon.
//
// A combined coupon is fixed at build time (odds and probability are frozen),
// then resolved automatically when all of its legs are settled.

import { db, store, uid, nowIso, track } from './store.js';
import { httpError } from './auth.js';
import { round } from './rng.js';

const MAX_LEGS = 5;
let onSettled = null;
export function setExpressHook(fn) {
  onSettled = fn;
}

export function buildExpress(user, ids) {
  if (!user) throw httpError(401, 'unauthorized');
  if (!Array.isArray(ids)) throw httpError(400, 'Нужно выбрать события');
  const uniq = [...new Set(ids.map(String))];
  if (uniq.length < 2) throw httpError(400, 'В экспресс нужно минимум 2 события');
  if (uniq.length > MAX_LEGS) throw httpError(400, `Максимум ${MAX_LEGS} событий в одном экспрессе`);
  if (uniq.length !== ids.length) throw httpError(400, 'События не должны повторяться');

  const s = db();
  const legs = uniq.map((id) => {
    const p = s.predictions[id];
    if (!p) throw httpError(404, 'Прогноз не найден');
    if (p.status !== 'pending') throw httpError(400, 'Одно из событий уже завершилось');
    if (new Date(p.startsAt).getTime() <= Date.now()) throw httpError(400, 'Одно из событий уже началось');
    if (p.locked) throw httpError(402, 'subscription_required');
    return {
      predictionId: p.id,
      sportId: p.sportId,
      leagueName: p.leagueName,
      home: p.home,
      away: p.away,
      startsAt: p.startsAt,
      market: p.market,
      pick: p.pick,
      line: p.line,
      probability: p.probability,
      bookOdds: p.bookOdds,
    };
  });

  const odds = round(legs.reduce((acc, l) => acc * (Number(l.bookOdds) || 1), 1), 2);
  const probability = round(legs.reduce((acc, l) => acc * (Number(l.probability) / 100), 1) * 100, 1);
  const express = {
    id: uid('expr_'),
    userId: user.id,
    legs,
    odds,
    probability,
    status: 'pending',
    createdAt: nowIso(),
    settledAt: null,
  };
  s.expresses = s.expresses || [];
  s.expresses.unshift(express);
  track('express.created', { userId: user.id, expressId: express.id, legs: legs.length, odds });
  store.save();
  return express;
}

export function listExpresses(userId, limit = 30) {
  return (db().expresses || []).filter((e) => e.userId === userId).slice(0, limit);
}

export function expressById(userId, id) {
  const item = (db().expresses || []).find((e) => e.id === id && e.userId === userId);
  if (!item) throw httpError(404, 'Экспресс не найден');
  return item;
}

export function deleteExpress(userId, id) {
  const s = db();
  const idx = (s.expresses || []).findIndex((e) => e.id === id && e.userId === userId);
  if (idx < 0) throw httpError(404, 'Экспресс не найден');
  if (s.expresses[idx].status !== 'pending') throw httpError(400, 'Завершённый экспресс нельзя удалить');
  s.expresses.splice(idx, 1);
  store.save();
  return { deleted: true };
}

export function legState(express) {
  const s = db();
  return express.legs.map((leg) => {
    const p = s.predictions[leg.predictionId];
    return {
      ...leg,
      status: p?.status || 'pending',
      scoreHome: p?.scoreHome ?? null,
      scoreAway: p?.scoreAway ?? null,
    };
  });
}

export function settleExpresses() {
  const s = db();
  let changed = 0;
  for (const ex of s.expresses || []) {
    if (ex.status !== 'pending') continue;
    const preds = ex.legs.map((l) => s.predictions[l.predictionId]);
    if (preds.some((p) => !p)) continue;
    const lost = preds.some((p) => p.status === 'lost');
    const settled = preds.every((p) => p.status === 'won' || p.status === 'lost');
    if (!lost && !settled) continue;
    ex.status = lost ? 'lost' : 'won';
    ex.settledAt = nowIso();
    changed++;
    const payout = ex.status === 'won' ? ex.odds : 0;
    s.notifications.unshift({
      id: uid('ntf_'),
      userId: ex.userId,
      type: 'express',
      title: ex.status === 'won' ? 'Экспресс зашёл' : 'Экспресс не зашёл',
      body: `${ex.legs.length} события · коэффициент ${ex.odds.toFixed(2)}${
        ex.status === 'won' ? ` · выплата ${payout.toFixed(2)}` : ''
      }`,
      meta: { expressId: ex.id, status: ex.status, odds: ex.odds },
      createdAt: nowIso(),
      read: false,
    });
    if (onSettled) {
      try {
        onSettled(ex);
      } catch (err) {
        console.error('[express] hook failed:', err.message);
      }
    }
  }
  if (changed) {
    track('express.settled', { count: changed });
    store.save();
  }
  return changed;
}

export function expressStats(userId) {
  const all = listExpresses(userId, 500);
  const settled = all.filter((e) => e.status !== 'pending');
  const won = settled.filter((e) => e.status === 'won').length;
  return {
    total: all.length,
    pending: all.filter((e) => e.status === 'pending').length,
    won,
    lost: settled.length - won,
    accuracy: settled.length ? Math.round((won / settled.length) * 1000) / 10 : 0,
  };
}

export { MAX_LEGS };
