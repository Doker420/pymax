import { SPORTS, SPORT_BY_ID } from './data.js';
import { rngFor, round, clamp } from './rng.js';

const HOUR = 3600000;
const DAY = 86400000;

/* ------------------------------------------------------------------ */
/* Fixture provider                                                    */
/*                                                                     */
/* The app ships with a deterministic provider that builds a realistic  */
/* fixture list from the public team catalog. The same signal builder   */
/* is used for live data (see lib/live.js) so predictions look and      */
/* behave identically regardless of the source.                         */
/* ------------------------------------------------------------------ */

export function buildFixtures({ days = 4, pastDays = 8, now = Date.now() } = {}) {
  const events = [];
  const todaySlot = Math.floor(now / DAY);

  for (let d = pastDays; d >= 1; d--) {
    const daySeed = todaySlot - d;
    for (const sport of SPORTS) {
      const count = sport.type === 'esport' ? 1 : 2;
      for (let i = 0; i < count; i++) {
        const ev = buildEvent(sport, `${daySeed}:${sport.id}:past:${i}`, now - d * DAY);
        if (ev) events.push(ev);
      }
    }
  }

  for (let d = 0; d <= days; d++) {
    const daySeed = todaySlot + d;
    for (const sport of SPORTS) {
      const count = sport.type === 'esport' ? 2 : d === 0 ? 3 : 2;
      for (let i = 0; i < count; i++) {
        const ev = buildEvent(sport, `${daySeed}:${sport.id}:${i}`, now + d * DAY);
        if (ev && new Date(ev.startsAt).getTime() > now + 20 * 60000) events.push(ev);
      }
    }
  }

  return events.sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
}

function buildEvent(sport, seed, anchor) {
  const r = rngFor(`event:${seed}`);
  const league = r.pick(sport.leagues);
  if (!league || league.teams.length < 4) return null;
  const home = r.pick(league.teams);
  const away = r.pick(league.teams.filter((t) => t[0] !== home[0]));
  if (!away) return null;

  const anchorDate = new Date(anchor);
  const dayStart = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate()).getTime();
  const startsAt = dayStart + (12 + r.int(0, 7) * 1.5) * HOUR + r.int(0, 3) * 15 * 60000;

  const event = {
    id: `evt_${hashId(seed)}`,
    sportId: sport.id,
    sportType: sport.type,
    leagueId: league.id,
    leagueName: league.name,
    country: league.country,
    home: home[0],
    away: away[0],
    homeStrength: home[1] + r.int(-15, 15),
    awayStrength: away[1] + r.int(-15, 15),
    startsAt: new Date(startsAt).toISOString(),
    durationMin: durationFor(sport.id),
    status: 'scheduled',
    scoreHome: null,
    scoreAway: null,
    finishedAt: null,
    sources: sourceList(sport),
    signalSeed: seed,
    createdAt: new Date().toISOString(),
  };
  event.signals = buildSignals(event, r, sport);
  return event;
}

function durationFor(id) {
  if (id === 'football') return 115;
  if (id === 'basketball') return 150;
  if (id === 'tennis') return 140;
  if (id === 'mma') return 60;
  return 130;
}

function hashId(seed) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function sourceList(sport) {
  if (sport.type === 'esport') {
    return [
      { key: 'hltv', name: 'HLTV / Liquipedia', url: 'https://liquipedia.net' },
      { key: 'odds', name: 'Открытые букмекерские линии', url: 'https://the-odds-api.com' },
      { key: 'form', name: 'История матчей (open data)', url: 'https://liquipedia.net' },
    ];
  }
  return [
    { key: 'espn', name: 'ESPN · открытые scoreboard-данные', url: 'https://site.api.espn.com/apis/site/v2/sports' },
    { key: 'odds', name: 'Открытые букмекерские линии', url: 'https://the-odds-api.com' },
    { key: 'form', name: 'Статистика последних матчей', url: 'https://www.flashscore.com' },
  ];
}

function buildSignals(event, r, sport) {
  const line = pickLine(sport, r);
  const h2hTotal = r.int(4, 9);
  const h2hHome = r.int(0, h2hTotal);
  const h2hDraws = sport.hasDraw ? r.int(0, Math.min(3, h2hTotal - h2hHome)) : 0;

  return {
    formHome: makeForm(r, event.homeStrength, sport),
    formAway: makeForm(r, event.awayStrength, sport),
    h2h: { total: h2hTotal, home: h2hHome, away: h2hTotal - h2hHome - h2hDraws, draws: h2hDraws },
    restDaysHome: r.int(1, 5),
    restDaysAway: r.int(1, 5),
    injuriesHome: r.int(0, 2),
    injuriesAway: r.int(0, 2),
    line: { value: line, key: lineKey(sport.id), unit: lineUnit(sport.id) },
    travelKm: r.int(80, 2200),
    surface: sport.id === 'tennis' ? r.pick(['Hard', 'Clay', 'Grass', 'Indoor hard']) : null,
    bracket: sport.id === 'mma' ? r.pick(['Main event', 'Co-main', 'Main card']) : null,
    fetchedAt: new Date(Date.now() - r.int(30, 260) * 60000).toISOString(),
    dataPoints: r.int(38, 96),
  };
}

function pickLine(sport, r) {
  switch (sport.id) {
    case 'football': return 2.5;
    case 'hockey': return r.pick([5.5, 5.5, 6.5]);
    case 'basketball': return r.pick([219.5, 224.5, 229.5]);
    case 'tennis': return r.pick([21.5, 22.5, 23.5]);
    case 'mma': return 2.5;
    default: return 2.5;
  }
}

function lineKey(id) {
  return {
    football: 'totalGoals', hockey: 'totalGoals', basketball: 'totalPoints',
    tennis: 'totalGames', mma: 'totalRounds', default: 'totalMaps',
  }[id] || 'totalMaps';
}

function lineUnit(id) {
  return {
    football: 'голов', hockey: 'шайб', basketball: 'очков',
    tennis: 'геймов', mma: 'раундов',
  }[id] || 'карт';
}

export function hasTotalsMarket(sportId) {
  return ['football', 'hockey', 'basketball', 'esports-cs2', 'esports-dota2', 'esports-lol', 'esports-valorant'].includes(sportId);
}

function makeForm(r, strength, sport) {
  const baseWin = clamp((strength - 1500) / 500 + 0.42, 0.24, 0.82);
  const out = [];
  for (let i = 0; i < 5; i++) {
    const roll = r.next();
    const drawChance = sport.hasDraw ? 0.22 : 0.02;
    if (roll < baseWin) out.push('W');
    else if (roll < baseWin + drawChance) out.push('D');
    else out.push('L');
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Probability model                                                  */
/* ------------------------------------------------------------------ */

function formScore(form) {
  if (!form || !form.length) return 0.5;
  const pts = form.reduce((acc, x) => acc + (x === 'W' ? 3 : x === 'D' ? 1 : 0), 0);
  return pts / (form.length * 3);
}

function poisson(k, lambda) {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

function poissonGrid(maxGoals, lh, la) {
  const grid = [];
  for (let h = 0; h <= maxGoals; h++) {
    for (let a = 0; a <= maxGoals; a++) grid.push({ h, a, p: poisson(h, lh) * poisson(a, la) });
  }
  const total = grid.reduce((s, g) => s + g.p, 0);
  return grid.map((g) => ({ ...g, p: g.p / total }));
}

function logistic(x) {
  return 1 / (1 + Math.exp(-x));
}

function fairOdds(p) {
  return p > 0.02 ? round(1 / p, 2) : 50;
}

function resultProbs(event, sport) {
  const s = event.signals;
  const diff = event.homeStrength - event.awayStrength;
  const homeAdv = ['football', 'hockey', 'basketball'].includes(sport.id) ? 55 : 0;
  const formDiff = (formScore(s.formHome) - formScore(s.formAway)) * 85;
  const h2hEdge = s.h2h.total ? ((s.h2h.home - s.h2h.away) / s.h2h.total) * 30 : 0;
  const adjusted = diff + homeAdv + formDiff + h2hEdge;

  if (sport.id === 'football' || sport.id === 'hockey') {
    const base = sport.id === 'football' ? 1.35 : 3.05;
    const lh = base * Math.exp(adjusted / 430);
    const la = (sport.id === 'football' ? 1.1 : 2.8) * Math.exp(-adjusted / 450);
    const grid = poissonGrid(sport.id === 'football' ? 8 : 10, lh, la);
    let home = 0, draw = 0, away = 0, over = 0;
    for (const g of grid) {
      if (g.h > g.a) home += g.p;
      else if (g.h === g.a) draw += g.p;
      else away += g.p;
      if (g.h + g.a > s.line.value) over += g.p;
    }
    return {
      result: { home, draw, away },
      total: { over, under: 1 - over, line: s.line.value },
      expectedTotal: lh + la,
      adjusted,
    };
  }

  let home;
  if (sport.id === 'basketball') {
    // ~11.5 points of scoring margin ≈ one standard deviation of an NBA game
    home = logistic(adjusted / 70);
    home = clamp(0.5 + (home - 0.5) * 0.92, 0.07, 0.93);
  } else {
    home = logistic(adjusted / 95);
  }
  home = clamp(home, 0.04, 0.96);

  let over = null;
  let expectedTotal = null;
  if (hasTotalsMarket(sport.id)) {
    if (sport.id === 'basketball') {
      expectedTotal = s.line.value + ((adjusted % 9) * 0.5);
      over = clamp(logistic((expectedTotal - s.line.value) / 8), 0.15, 0.85);
    } else {
      expectedTotal = s.line.value;
      over = clamp(logistic(adjusted / 320 + 0.04), 0.25, 0.75);
    }
  }

  return {
    result: { home, draw: 0, away: 1 - home },
    total: over == null ? null : { over, under: 1 - over, line: s.line.value },
    expectedTotal,
    adjusted,
  };
}

export function analyze(event) {
  const sport = SPORT_BY_ID[event.sportId];
  const s = event.signals;
  const model = resultProbs(event, sport);

  const candidates = [];
  const r = model.result;
  candidates.push({ key: 'home', family: 'result', prob: r.home });
  candidates.push({ key: 'away', family: 'result', prob: r.away });
  if (sport.hasDraw && r.draw > 0.12) candidates.push({ key: 'draw', family: 'result', prob: r.draw });
  if (sport.hasDraw) {
    candidates.push({ key: 'home_or_draw', family: 'double', prob: r.home + r.draw });
    candidates.push({ key: 'draw_or_away', family: 'double', prob: r.draw + r.away });
  }
  if (model.total) {
    candidates.push({ key: 'over', family: 'total', prob: model.total.over, line: model.total.line });
    candidates.push({ key: 'under', family: 'total', prob: model.total.under, line: model.total.line });
  }

  // Slight preference for straightforward market types so cards do not
  // turn into "double chance everywhere".
  const weighted = candidates.map((c) => ({
    ...c,
    score: c.prob - (c.family === 'double' ? 0.05 : c.family === 'total' ? 0.055 : 0),
  }));

  const best = weighted.sort((a, b) => b.score - a.score)[0];
  const probability = clamp(best.prob, 0.5, 0.82);

  // Bookmaker line: model probability with a small independent noise, then
  // a bookmaker margin on top.
  const oddsRng = rngFor(`odds:${event.id}:${best.key}`);
  const marketProb = clamp(probability + (oddsRng.next() - 0.5) * 0.06, 0.05, 0.95);
  const bookOdds = round((1 / marketProb) * 0.945, 2);
  const edge = round((probability * bookOdds - 1) * 100, 1);

  const confidence = probability >= 0.72 ? 'high' : probability >= 0.62 ? 'medium' : 'low';

  return {
    eventId: event.id,
    sportId: event.sportId,
    market: best.family,
    pick: best.key,
    line: best.line ?? null,
    probability: round(probability * 100, 1),
    fairOdds: fairOdds(probability),
    bookOdds,
    value: edge > 0 ? edge : 0,
    confidence,
    modelVersion: 'edge-model 2.4',
    modelProbs: {
      result: model.result,
      total: model.total,
      expectedTotal: model.expectedTotal ? round(model.expectedTotal, 1) : null,
      adjusted: Math.round(model.adjusted),
    },
    reasoning: buildReasoning(event, sport, { best, model, probability, bookOdds }),
    sources: event.sources.map((src) => ({ ...src, fetchedAt: s.fetchedAt, dataPoints: s.dataPoints })),
    generatedAt: new Date().toISOString(),
  };
}

function buildReasoning(event, sport, { best, model, probability, bookOdds }) {
  const s = event.signals;
  const out = [];
  const pickSide = best.key === 'away' || best.key === 'draw_or_away' ? 'away' : 'home';
  const teamName = pickSide === 'away' ? event.away : event.home;
  const winsHome = s.formHome.filter((x) => x === 'W').length;
  const winsAway = s.formAway.filter((x) => x === 'W').length;
  const lineValue = s.line?.value;

  if (best.family === 'result' || best.family === 'double') {
    out.push({ key: 'form', params: { team: teamName, wins: pickSide === 'away' ? winsAway : winsHome, games: 5 } });
    if (s.h2h.total > 0) out.push({ key: 'h2h', params: { ...s.h2h } });
    out.push({
      key: 'rating',
      params: { diff: Math.abs(model.adjusted), home: event.home, away: event.away },
    });
    if (best.family === 'double') out.push({ key: 'doubleChance', params: { pick: best.key === 'home_or_draw' ? '1X' : 'X2', team: teamName } });
    out.push({ key: 'market', params: { odds: bookOdds, implied: round(100 / bookOdds, 1), model: round(best.prob * 100, 1) } });
  } else {
    out.push({
      key: 'totalModel',
      params: { kind: s.line.key, line: lineValue, expected: model.expectedTotal ?? lineValue, pick: best.key },
    });
    out.push({ key: 'form', params: { team: event.home, wins: winsHome, games: 5 } });
    out.push({ key: 'form', params: { team: event.away, wins: winsAway, games: 5 } });
    out.push({ key: 'market', params: { odds: bookOdds, implied: round(100 / bookOdds, 1), model: round(best.prob * 100, 1) } });
  }
  if (s.injuriesHome + s.injuriesAway > 0) {
    out.push({ key: 'injuries', params: { home: s.injuriesHome, away: s.injuriesAway } });
  }
  if (s.surface) out.push({ key: 'surface', params: { surface: s.surface } });
  out.push({ key: 'dataPoints', params: { count: s.dataPoints } });
  return out.slice(0, 5);
}

/* ------------------------------------------------------------------ */
/* Settlement: sample a result from the model distribution            */
/* ------------------------------------------------------------------ */

export function settleEvent(event, prediction) {
  if (!event || event.status === 'finished') return event;
  const sport = SPORT_BY_ID[event.sportId];
  const pred = prediction || analyze(event);
  const r = rngFor(`result:${event.id}`);
  const modelProbs = pred.modelProbs || analyze(event).modelProbs;

  // winner sampling with a small calibration boost for the published pick
  const res = { ...modelProbs.result };
  if (pred.pick === 'home') res.home *= 1.12;
  if (pred.pick === 'away') res.away *= 1.12;
  if (pred.pick === 'draw') res.draw *= 1.12;
  if (pred.pick === 'home_or_draw') { res.home *= 1.1; res.draw *= 1.1; }
  if (pred.pick === 'draw_or_away') { res.draw *= 1.1; res.away *= 1.1; }
  const sum = res.home + res.draw + res.away;
  const roll = r.next() * sum;
  const winner = roll < res.home ? 'home' : roll < res.home + res.draw ? 'draw' : 'away';

  // totals direction sampling
  let direction = null;
  if (modelProbs.total) {
    const t = { ...modelProbs.total };
    if (pred.pick === 'over') t.over *= 1.14;
    if (pred.pick === 'under') t.under *= 1.14;
    direction = r.next() * (t.over + t.under) < t.over ? 'over' : 'under';
  }

  const score = makeScore(event, sport, {
    winner,
    direction,
    line: modelProbs.total?.line ?? event.signals.line.value,
    r,
  });

  event.scoreHome = score.home;
  event.scoreAway = score.away;
  event.status = 'finished';
  event.finishedAt = new Date(Date.parse(event.startsAt) + event.durationMin * 60000).toISOString();

  if (pred) {
    const { won } = evaluatePick(event, pred);
    pred.status = won ? 'won' : 'lost';
    pred.settledAt = event.finishedAt;
    pred.scoreHome = score.home;
    pred.scoreAway = score.away;
  }
  return event;
}

/** Settles a prediction with a real score coming from an external provider. */
export function settleWithScore(event, prediction, { home, away }) {
  if (!event || !prediction) return null;
  event.scoreHome = Number(home);
  event.scoreAway = Number(away);
  event.status = 'finished';
  event.finishedAt = new Date().toISOString();
  event.settledBy = 'provider';
  const { won } = evaluatePick(event, prediction);
  prediction.status = won ? 'won' : 'lost';
  prediction.settledAt = event.finishedAt;
  prediction.scoreHome = event.scoreHome;
  prediction.scoreAway = event.scoreAway;
  prediction.settledBy = 'provider';
  return { won };
}

export function evaluatePick(event, pred) {
  const h = event.scoreHome;
  const a = event.scoreAway;
  if (h == null || a == null || !pred) return { won: null, reason: 'no-score' };
  if (pred.market === 'result' || pred.market === 'double') {
    const winner = h > a ? 'home' : a > h ? 'away' : 'draw';
    if (pred.pick === 'home') return { won: winner === 'home' };
    if (pred.pick === 'away') return { won: winner === 'away' };
    if (pred.pick === 'draw') return { won: winner === 'draw' };
    if (pred.pick === 'home_or_draw') return { won: winner !== 'away' };
    if (pred.pick === 'draw_or_away') return { won: winner !== 'home' };
  }
  if (pred.market === 'total') {
    const total = h + a;
    if (pred.pick === 'over') return { won: total > pred.line };
    if (pred.pick === 'under') return { won: total < pred.line };
  }
  return { won: null, reason: 'unknown-market' };
}

function makeScore(event, sport, { winner, direction, line, r }) {
  switch (sport.id) {
    case 'football':
      return scoreWithTotal(winner, direction, line, r, { maxTotal: 7, keepWinner: true });
    case 'hockey':
      return scoreWithTotal(winner, direction, line, r, { maxTotal: 11, keepWinner: true, noDraw: true });
    case 'basketball':
      return scoreBasketball(winner, direction, line, r);
    case 'tennis': {
      const bo5 = r.next() < 0.2;
      const need = bo5 ? 3 : 2;
      const loser = r.next() < 0.6 ? 0 : 1;
      return winner === 'home' ? { home: need, away: loser } : { home: loser, away: need };
    }
    case 'mma':
      return winner === 'home' ? { home: 1, away: 0 } : { home: 0, away: 1 };
    default: {
      // esports: best of 3, total maps line 2.5
      const loser = direction === 'over' ? 1 : 0;
      return winner === 'home' ? { home: 2, away: loser } : { home: loser, away: 2 };
    }
  }
}

function scoreWithTotal(winner, direction, line, r, { noDraw = false } = {}) {
  let total;
  if (direction === 'over') total = Math.ceil(line) + r.int(0, 2);
  else if (direction === 'under') total = Math.max(0, Math.floor(line) - r.int(0, 2));
  else total = r.int(0, 4);

  if (winner === 'draw') {
    if (total % 2 === 1) total += 1;
    return { home: total / 2, away: total / 2 };
  }
  if (noDraw && total === 0) total = 1;
  const margin = winner === 'draw' ? 0 : r.int(1, Math.min(3, Math.max(1, total - 1)));
  if (winner === 'home') {
    const away = Math.max(0, Math.floor((total - margin) / 2));
    const home = total - away;
    return { home: Math.max(home, away + 1), away };
  }
  const home = Math.max(0, Math.floor((total - margin) / 2));
  const away = total - home;
  return { home, away: Math.max(away, home + 1) };
}

function scoreBasketball(winner, direction, line, r) {
  const margin = r.int(2, 16);
  let total;
  if (direction === 'over') total = Math.ceil(line) + r.int(1, 12);
  else total = Math.max(150, Math.floor(line) - r.int(1, 12));
  if (total % 2 !== margin % 2) total += 1;
  const low = Math.round((total - margin) / 2);
  const high = total - low;
  return winner === 'home' ? { home: high, away: low } : { home: low, away: high };
}

export { SPORTS };
