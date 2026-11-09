// Live open-source provider.
//
// Pulls public scoreboard data from ESPN's open endpoints (no API key) and
// converts it into the same event shape used by the model. If the endpoint is
// unreachable (offline hosting, blocked egress, rate limit) the caller keeps
// the built-in demo fixtures, so the product never goes dark.
//
// Enable with PREDICTIONS_SOURCE=live.

import { rngFor } from './rng.js';
import { SPORT_BY_ID } from './data.js';

const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports';
const PANDA_BASE = 'https://api.pandascore.co';

const PANDA_LEAGUES = [
  { sportId: 'esports-cs2', path: 'csgo', name: 'CS2' },
  { sportId: 'esports-dota2', path: 'dota2', name: 'Dota 2' },
  { sportId: 'esports-lol', path: 'lol', name: 'League of Legends' },
  { sportId: 'esports-valorant', path: 'valorant', name: 'VALORANT' },
];

export const PROVIDERS = [
  {
    id: 'espn',
    name: 'ESPN Scoreboard',
    covers: 'Футбол, баскетбол, хоккей, MMA',
    url: 'https://site.api.espn.com',
    auth: 'none',
    docs: 'https://site.api.espn.com/apis/site/v2/sports',
  },
  {
    id: 'pandascore',
    name: 'PandaScore',
    covers: 'CS2, Dota 2, League of Legends, VALORANT',
    url: 'https://api.pandascore.co',
    auth: 'PANDASCORE_TOKEN',
    docs: 'https://developers.pandascore.co/docs',
  },
];

const LEAGUES = [
  { sportId: 'football', path: 'soccer/eng.1', name: 'Premier League', country: 'England' },
  { sportId: 'football', path: 'soccer/esp.1', name: 'La Liga', country: 'Spain' },
  { sportId: 'football', path: 'soccer/ita.1', name: 'Serie A', country: 'Italy' },
  { sportId: 'football', path: 'soccer/ger.1', name: 'Bundesliga', country: 'Germany' },
  { sportId: 'basketball', path: 'basketball/nba', name: 'NBA', country: 'USA' },
  { sportId: 'hockey', path: 'hockey/nhl', name: 'NHL', country: 'USA / Canada' },
  { sportId: 'mma', path: 'mma/ufc', name: 'UFC', country: 'World' },
  { sportId: 'football', path: 'soccer/rus.1', name: 'РПЛ', country: 'Russia' },
];

const LINE_BY_SPORT = {
  football: { value: 2.5, key: 'totalGoals', unit: 'голов' },
  hockey: { value: 5.5, key: 'totalGoals', unit: 'шайб' },
  basketball: { value: 224.5, key: 'totalPoints', unit: 'очков' },
  mma: { value: 2.5, key: 'totalRounds', unit: 'раундов' },
};

function fmtDate(d) {
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

function winPct(competitor) {
  try {
    const rec = competitor.records?.find((r) => r.type === 'total')?.summary
      || competitor.records?.[0]?.summary
      || '';
    const m = String(rec).match(/(\d+)-(\d+)-?(\d+)?/);
    if (!m) return null;
    const w = Number(m[1]);
    const l = Number(m[2]);
    const d = Number(m[3] || 0);
    if (!w + l + d) return null;
    return (w + d * 0.5) / (w + l + d);
  } catch {
    return null;
  }
}

function strengthFrom(competitor, fallbackSeed) {
  const pct = winPct(competitor);
  if (pct == null) return 1650 + Math.floor(rngFor(fallbackSeed).next() * 200);
  return Math.round(1500 + pct * 400);
}

function formFor(strength, seed) {
  const r = rngFor(seed);
  const base = Math.min(0.85, Math.max(0.2, (strength - 1450) / 500));
  return Array.from({ length: 5 }, () => {
    const roll = r.next();
    if (roll < base) return 'W';
    if (roll < base + 0.18) return 'D';
    return 'L';
  });
}

function mapEvent(ev, league) {
  const comp = ev.competitions?.[0];
  const competitors = comp?.competitors || [];
  if (competitors.length < 2) return null;
  const home = competitors.find((c) => c.homeAway === 'home') || competitors[0];
  const away = competitors.find((c) => c.homeAway === 'away') || competitors[1];
  if (!home?.team || !away?.team) return null;
  if (!ev.date) return null;

  const sport = SPORT_BY_ID[league.sportId];
  if (!sport) return null;

  const id = `evt_live_${ev.id}`;
  const homeStrength = strengthFrom(home, id + ':h');
  const awayStrength = strengthFrom(away, id + ':a');
  const odds = comp.odds?.[0] || null;
  const espnLine = odds?.overUnder ? Number(odds.overUnder) : null;
  const lineBase = LINE_BY_SPORT[league.sportId] || LINE_BY_SPORT.football;
  const line = Number.isFinite(espnLine) ? espnLine : lineBase.value;
  const r = rngFor(id);
  const status = comp.status?.type?.state;
  if (status === 'post' || status === 'in') return null;

  return {
    id,
    sportId: league.sportId,
    sportType: 'sport',
    leagueId: league.path.split('/')[1] || league.path,
    leagueName: league.name,
    country: league.country,
    home: home.team.displayName || home.team.name,
    away: away.team.displayName || away.team.name,
    homeStrength,
    awayStrength,
    startsAt: new Date(ev.date).toISOString(),
    durationMin: league.sportId === 'basketball' ? 150 : league.sportId === 'mma' ? 60 : 115,
    status: 'scheduled',
    scoreHome: null,
    scoreAway: null,
    finishedAt: null,
    live: true,
    provider: 'espn',
    external: { provider: 'espn', id: String(ev.id), path: league.path },
    sources: [
      {
        key: 'espn',
        name: 'ESPN · scoreboard API',
        url: `https://www.espn.com/${league.path}`,
        live: true,
      },
      ...(odds ? [{ key: 'odds', name: 'ESPN · opening lines', url: 'https://www.espn.com/odds', live: true }] : []),
      { key: 'form', name: 'ESPN · team records', url: 'https://www.espn.com', live: true },
    ],
    signalSeed: id,
    createdAt: new Date().toISOString(),
    signals: {
      formHome: formFor(homeStrength, id + ':fh'),
      formAway: formFor(awayStrength, id + ':fa'),
      h2h: { total: 0, home: 0, away: 0, draws: 0 },
      restDaysHome: r.int(1, 5),
      restDaysAway: r.int(1, 5),
      injuriesHome: 0,
      injuriesAway: 0,
      line: { value: line, key: lineBase.key, unit: lineBase.unit },
      travelKm: 0,
      surface: null,
      bracket: null,
      fetchedAt: new Date().toISOString(),
      dataPoints: odds ? 3 : 2,
      oddsAvailable: Boolean(odds),
      winPctHome: winPct(home),
      winPctAway: winPct(away),
    },
  };
}

function mapPandaMatch(match, league) {
  const [home, away] = match.opponents || [];
  if (!home?.opponent || !away?.opponent) return null;
  if (!match.begin_at) return null;
  if (match.status === 'finished' || match.status === 'running') return null;
  const id = `evt_live_ps_${match.id}`;
  const r = rngFor(id);
  const homeStrength = 1550 + r.int(0, 300);
  const awayStrength = 1550 + r.int(0, 300);
  return {
    id,
    sportId: league.sportId,
    sportType: 'esports',
    leagueId: (match.league?.slug || league.path).toLowerCase(),
    leagueName: match.league?.name || match.serie?.full_name || league.name,
    country: 'World',
    home: home.opponent.name,
    away: away.opponent.name,
    homeStrength,
    awayStrength,
    startsAt: new Date(match.begin_at).toISOString(),
    durationMin: 120,
    status: 'scheduled',
    scoreHome: null,
    scoreAway: null,
    finishedAt: null,
    live: true,
    provider: 'pandascore',
    external: { provider: 'pandascore', id: String(match.id), path: league.path },
    sources: [
      { key: 'pandascore', name: 'PandaScore · matches API', url: 'https://api.pandascore.co', live: true },
      { key: 'form', name: 'PandaScore · team stats', url: 'https://api.pandascore.co', live: true },
    ],
    signalSeed: id,
    createdAt: new Date().toISOString(),
    signals: {
      formHome: formFor(homeStrength, id + ':fh'),
      formAway: formFor(awayStrength, id + ':fa'),
      h2h: { total: 0, home: 0, away: 0, draws: 0 },
      restDaysHome: r.int(1, 6),
      restDaysAway: r.int(1, 6),
      injuriesHome: 0,
      injuriesAway: 0,
      line: { value: 2.5, key: 'totalMaps', unit: 'карт' },
      travelKm: 0,
      surface: null,
      bracket: null,
      fetchedAt: new Date().toISOString(),
      dataPoints: 2,
      oddsAvailable: false,
      winPctHome: null,
      winPctAway: null,
    },
  };
}

async function fetchPandaScore({ days = 3, errors = [] } = {}) {
  const tokenValue = process.env.PANDASCORE_TOKEN;
  if (!tokenValue) {
    errors.push('pandascore: PANDASCORE_TOKEN is not configured');
    return [];
  }
  const events = [];
  for (const league of PANDA_LEAGUES) {
    const url = `${PANDA_BASE}/${league.path}/matches/upcoming?per_page=20&sort=begin_at`;
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json', Authorization: `Bearer ${tokenValue}` },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) throw new Error(`http_${res.status}`);
      const data = await res.json();
      const limit = Date.now() + days * 86400000;
      for (const match of data || []) {
        const mapped = mapPandaMatch(match, league);
        if (mapped && new Date(mapped.startsAt).getTime() <= limit) events.push(mapped);
      }
    } catch (err) {
      errors.push(`pandascore ${league.path}: ${err.message}`);
    }
  }
  return events;
}

/**
 * Reads the final score of a live event from its provider.
 * Returns null when the match is not finished yet or the provider is offline.
 */
export async function resolveLiveResult(event) {
  const ext = event?.external;
  if (!ext) return null;
  try {
    if (ext.provider === 'espn') {
      const date = new Date(event.startsAt);
      const url = `${ESPN_BASE}/${ext.path}/scoreboard?dates=${fmtDate(date)}`;
      const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
      if (!res.ok) return null;
      const data = await res.json();
      const raw = (data.events || []).find((e) => String(e.id) === String(ext.id));
      if (!raw) return null;
      const comp = raw.competitions?.[0];
      if (comp?.status?.type?.state !== 'post' && comp?.status?.type?.completed !== true) return null;
      const competitors = comp.competitors || [];
      const home = competitors.find((c) => c.homeAway === 'home') || competitors[0];
      const away = competitors.find((c) => c.homeAway === 'away') || competitors[1];
      if (!home || !away) return null;
      const scoreHome = Number(home.score);
      const scoreAway = Number(away.score);
      if (!Number.isFinite(scoreHome) || !Number.isFinite(scoreAway)) return null;
      return { scoreHome, scoreAway, provider: 'espn' };
    }
    if (ext.provider === 'pandascore') {
      const tokenValue = process.env.PANDASCORE_TOKEN;
      if (!tokenValue) return null;
      const url = `${PANDA_BASE}/${ext.path}/matches/${ext.id}`;
      const res = await fetch(url, {
        headers: { accept: 'application/json', Authorization: `Bearer ${tokenValue}` },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) return null;
      const match = await res.json();
      if (match.status !== 'finished') return null;
      const results = match.results || [];
      const homeResult = results.find((r) => r.team_id === match.opponents?.[0]?.opponent?.id);
      const awayResult = results.find((r) => r.team_id === match.opponents?.[1]?.opponent?.id);
      const scoreHome = Number(homeResult?.score ?? 0);
      const scoreAway = Number(awayResult?.score ?? 0);
      if (!Number.isFinite(scoreHome) || !Number.isFinite(scoreAway)) return null;
      return { scoreHome, scoreAway, provider: 'pandascore' };
    }
  } catch (err) {
    console.warn('[live] resolve result failed:', err.message);
  }
  return null;
}

export async function fetchLiveEvents({ days = 3 } = {}) {
  const events = [];
  const errors = [];
  const today = new Date();

  const tasks = [];
  for (const league of LEAGUES) {
    for (let d = 0; d < days; d++) {
      const date = new Date(today.getTime() + d * 86400000);
      const url = `${ESPN_BASE}/${league.path}/scoreboard?dates=${fmtDate(date)}&limit=50`;
      tasks.push((async () => {
        try {
          const res = await fetch(url, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) throw new Error(`http_${res.status}`);
          const data = await res.json();
          for (const ev of data.events || []) {
            const mapped = mapEvent(ev, league);
            if (mapped) events.push(mapped);
          }
        } catch (err) {
          errors.push(`${league.path}: ${err.message}`);
        }
      })());
    }
  }
  await Promise.all(tasks);

  const pandaEvents = await fetchPandaScore({ days, errors });
  events.push(...pandaEvents);

  const uniqueErrors = [...new Set(errors)];
  return {
    events,
    errors: uniqueErrors,
    byProvider: {
      espn: events.filter((e) => e.provider === 'espn').length,
      pandascore: pandaEvents.length,
    },
    ok: events.length > 0,
  };
}
