// Catalog of sports, leagues and teams used by the fixture provider and the UI.
// Team strength values are a rough public "Elo-like" baseline used by the model.

export const SPORTS = [
  {
    id: 'football',
    emoji: '⚽',
    accent: '#5eead4',
    type: 'sport',
    marketStyle: 'three-way',
    scoreRange: [0, 4],
    hasDraw: true,
    leagues: [
      {
        id: 'epl',
        name: 'Premier League',
        country: 'England',
        teams: [
          ['Arsenal', 1935], ['Manchester City', 1960], ['Liverpool', 1940], ['Chelsea', 1850],
          ['Tottenham', 1830], ['Manchester United', 1815], ['Newcastle', 1840], ['Aston Villa', 1825],
        ],
      },
      {
        id: 'laliga',
        name: 'La Liga',
        country: 'Spain',
        teams: [
          ['Real Madrid', 1955], ['Barcelona', 1920], ['Atlético Madrid', 1865], ['Athletic Bilbao', 1810],
          ['Real Sociedad', 1780], ['Villarreal', 1775], ['Sevilla', 1740], ['Valencia', 1710],
        ],
      },
      {
        id: 'seriea',
        name: 'Serie A',
        country: 'Italy',
        teams: [
          ['Inter', 1895], ['Milan', 1840], ['Juventus', 1845], ['Napoli', 1850],
          ['Atalanta', 1835], ['Roma', 1795], ['Lazio', 1785], ['Fiorentina', 1755],
        ],
      },
      {
        id: 'bundesliga',
        name: 'Bundesliga',
        country: 'Germany',
        teams: [
          ['Bayern München', 1945], ['Bayer Leverkusen', 1890], ['Borussia Dortmund', 1855], ['RB Leipzig', 1840],
          ['Stuttgart', 1790], ['Eintracht Frankfurt', 1770], ['Freiburg', 1730], ['Wolfsburg', 1700],
        ],
      },
      {
        id: 'rpl',
        name: 'РПЛ',
        country: 'Russia',
        teams: [
          ['Зенит', 1830], ['Краснодар', 1790], ['Спартак', 1745], ['ЦСКА', 1740],
          ['Динамо Москва', 1735], ['Локомотив', 1720], ['Ростов', 1660], ['Рубин', 1630],
        ],
      },
    ],
  },
  {
    id: 'hockey',
    emoji: '🏒',
    accent: '#7dd3fc',
    type: 'sport',
    marketStyle: 'moneyline',
    scoreRange: [0, 6],
    hasDraw: false,
    leagues: [
      {
        id: 'nhl',
        name: 'NHL',
        country: 'USA / Canada',
        teams: [
          ['Toronto Maple Leafs', 1880], ['Montreal Canadiens', 1750], ['New York Rangers', 1860], ['Boston Bruins', 1845],
          ['Edmonton Oilers', 1890], ['Colorado Avalanche', 1870], ['Florida Panthers', 1900], ['Tampa Bay Lightning', 1830],
        ],
      },
      {
        id: 'khl',
        name: 'КХЛ',
        country: 'Russia',
        teams: [
          ['СКА', 1840], ['ЦСКА', 1810], ['Динамо Москва', 1795], ['Ак Барс', 1805],
          ['Металлург', 1790], ['Авангард', 1760], ['Локомотив', 1755], ['Спартак', 1710],
        ],
      },
    ],
  },
  {
    id: 'basketball',
    emoji: '🏀',
    accent: '#fbbf24',
    type: 'sport',
    marketStyle: 'moneyline',
    scoreRange: [90, 130],
    hasDraw: false,
    leagues: [
      {
        id: 'nba',
        name: 'NBA',
        country: 'USA',
        teams: [
          ['Los Angeles Lakers', 1830], ['Boston Celtics', 1900], ['Golden State Warriors', 1815], ['Milwaukee Bucks', 1850],
          ['Denver Nuggets', 1875], ['Miami Heat', 1800], ['Phoenix Suns', 1810], ['New York Knicks', 1820],
        ],
      },
      {
        id: 'euroleague',
        name: 'EuroLeague',
        country: 'Europe',
        teams: [
          ['Real Madrid', 1870], ['Panathinaikos', 1840], ['Fenerbahçe', 1820], ['Olympiacos', 1830],
          ['Barcelona', 1790], ['Monaco', 1780], ['Anadolu Efes', 1770], ['Žalgiris', 1720],
        ],
      },
    ],
  },
  {
    id: 'tennis',
    emoji: '🎾',
    accent: '#a3e635',
    type: 'sport',
    marketStyle: 'moneyline',
    scoreRange: [0, 3],
    hasDraw: false,
    leagues: [
      {
        id: 'atp',
        name: 'ATP Tour',
        country: 'World',
        teams: [
          ['Carlos Alcaraz', 1870], ['Jannik Sinner', 1880], ['Novak Djokovic', 1800], ['Daniil Medvedev', 1790],
          ['Alexander Zverev', 1780], ['Holger Rune', 1710], ['Andrey Rublev', 1720], ['Stefanos Tsitsipas', 1690],
        ],
      },
      {
        id: 'wta',
        name: 'WTA Tour',
        country: 'World',
        teams: [
          ['Aryna Sabalenka', 1820], ['Iga Świątek', 1860], ['Coco Gauff', 1760], ['Elena Rybakina', 1740],
          ['Jessica Pegula', 1690], ['Qinwen Zheng', 1700], ['Ons Jabeur', 1640], ['Markéta Vondroušová', 1650],
        ],
      },
    ],
  },
  {
    id: 'mma',
    emoji: '🥊',
    accent: '#fb7185',
    type: 'sport',
    marketStyle: 'moneyline',
    scoreRange: [0, 1],
    hasDraw: false,
    leagues: [
      {
        id: 'ufc',
        name: 'UFC',
        country: 'World',
        teams: [
          ['Islam Makhachev', 1800], ['Alex Pereira', 1790], ['Jon Jones', 1850], ['Israel Adesanya', 1720],
          ['Alexander Volkanovski', 1760], ['Ilia Topuria', 1770], ['Dricus du Plessis', 1730], ['Leon Edwards', 1740],
        ],
      },
      {
        id: 'boxing',
        name: 'Boxing',
        country: 'World',
        teams: [
          ['Oleksandr Usyk', 1870], ['Tyson Fury', 1830], ['Anthony Joshua', 1790], ['Deontay Wilder', 1740],
          ['Dmitry Bivol', 1820], ['Artur Beterbiev', 1825], ['Canelo Álvarez', 1800], ['Jai Opetaia', 1720],
        ],
      },
    ],
  },
  {
    id: 'esports-cs2',
    emoji: '🔫',
    accent: '#c084fc',
    type: 'esport',
    marketStyle: 'maps',
    scoreRange: [0, 2],
    hasDraw: false,
    leagues: [
      {
        id: 'cs2',
        name: 'CS2 · Tier-1',
        country: 'World',
        teams: [
          ['Natus Vincere', 1820], ['Team Vitality', 1850], ['G2 Esports', 1810], ['FaZe Clan', 1780],
          ['Team Spirit', 1840], ['MOUZ', 1800], ['Astralis', 1720], ['Heroic', 1700],
        ],
      },
    ],
  },
  {
    id: 'esports-dota2',
    emoji: '🛡️',
    accent: '#f472b6',
    type: 'esport',
    marketStyle: 'maps',
    scoreRange: [0, 2],
    hasDraw: false,
    leagues: [
      {
        id: 'dota2',
        name: 'Dota 2 · Tier-1',
        country: 'World',
        teams: [
          ['Team Spirit', 1860], ['Gaimin Gladiators', 1780], ['Team Liquid', 1800], ['Tundra Esports', 1790],
          ['BetBoom Team', 1810], ['Xtreme Gaming', 1830], ['Falcons', 1770], ['PARIVISION', 1760],
        ],
      },
    ],
  },
  {
    id: 'esports-lol',
    emoji: '⚔️',
    accent: '#38bdf8',
    type: 'esport',
    marketStyle: 'maps',
    scoreRange: [0, 2],
    hasDraw: false,
    leagues: [
      {
        id: 'lol',
        name: 'League of Legends',
        country: 'World',
        teams: [
          ['T1', 1860], ['Gen.G', 1850], ['JD Gaming', 1840], ['Bilibili Gaming', 1830],
          ['G2 Esports', 1790], ['Fnatic', 1750], ['Hanwha Life', 1810], ['KT Rolster', 1760],
        ],
      },
    ],
  },
  {
    id: 'esports-valorant',
    emoji: '🎯',
    accent: '#f97316',
    type: 'esport',
    marketStyle: 'maps',
    scoreRange: [0, 2],
    hasDraw: false,
    leagues: [
      {
        id: 'valorant',
        name: 'VALORANT Champions',
        country: 'World',
        teams: [
          ['Sentinels', 1760], ['Fnatic', 1830], ['Paper Rex', 1810], ['EDward Gaming', 1790],
          ['Team Heretics', 1770], ['Leviatán', 1750], ['Team Liquid', 1740], ['DRX', 1720],
        ],
      },
    ],
  },
];

export const SPORT_BY_ID = Object.fromEntries(SPORTS.map((s) => [s.id, s]));

export const SPORT_LABELS = {
  football: { ru: 'Футбол', en: 'Football', es: 'Fútbol', de: 'Fußball' },
  hockey: { ru: 'Хоккей', en: 'Hockey', es: 'Hockey', de: 'Eishockey' },
  basketball: { ru: 'Баскетбол', en: 'Basketball', es: 'Baloncesto', de: 'Basketball' },
  tennis: { ru: 'Теннис', en: 'Tennis', es: 'Tenis', de: 'Tennis' },
  mma: { ru: 'Единоборства', en: 'Combat sports', es: 'Deportes de combate', de: 'Kampfsport' },
  'esports-cs2': { ru: 'Киберспорт · CS2', en: 'Esports · CS2', es: 'Esports · CS2', de: 'E-Sport · CS2' },
  'esports-dota2': { ru: 'Киберспорт · Dota 2', en: 'Esports · Dota 2', es: 'Esports · Dota 2', de: 'E-Sport · Dota 2' },
  'esports-lol': { ru: 'Киберспорт · LoL', en: 'Esports · LoL', es: 'Esports · LoL', de: 'E-Sport · LoL' },
  'esports-valorant': { ru: 'Киберспорт · Valorant', en: 'Esports · Valorant', es: 'Esports · Valorant', de: 'E-Sport · Valorant' },
};

export function leagueById(sportId, leagueId) {
  const sport = SPORT_BY_ID[sportId];
  if (!sport) return null;
  return sport.leagues.find((l) => l.id === leagueId) || null;
}

export function sportLabel(sportId, lang = 'ru') {
  return SPORT_LABELS[sportId]?.[lang] || SPORT_LABELS[sportId]?.en || sportId;
}
