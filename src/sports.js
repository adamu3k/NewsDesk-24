// Sports hub data: scores, tables and top scorers from football-data.org,
// and official highlight videos from the leagues' own YouTube channels.
// Everything is cached in memory so the free API limit (10 calls a minute) is never hit.
const { settings } = require('./db');

const API = 'https://api.football-data.org/v4';
const cache = new Map();

async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  try {
    const value = await fn();
    cache.set(key, { at: Date.now(), value });
    return value;
  } catch (e) {
    if (hit) return hit.value; // keep showing the last good data
    throw e;
  }
}

const COMP_NAMES = { PL: 'Premier League', CL: 'Champions League', PD: 'LaLiga', SA: 'Serie A', BL1: 'Bundesliga', FL1: 'Ligue 1', DED: 'Eredivisie', PPL: 'Primeira Liga', ELC: 'Championship', EC: 'Euros', WC: 'World Cup', BSA: 'Brasileirão' };

async function config() {
  const s = await settings();
  const comps = String(s.sports_competitions || 'PL,CL,PD,SA,BL1,FL1').split(',').map(c => c.trim().toUpperCase()).filter(Boolean);
  return { token: (s.football_data_token || process.env.FOOTBALL_DATA_TOKEN || '').trim(), comps, channels: String(s.highlight_channels || '').split(/[\s,]+/).filter(c => /^UC[\w-]{22}$/.test(c)) };
}

async function api(path, token) {
  const r = await fetch(API + path, { headers: { 'X-Auth-Token': token }, signal: AbortSignal.timeout(10000) });
  if (r.status === 429) throw new Error('The football data service is busy. Try again in a minute.');
  if (r.status === 403) throw new Error('This competition is not on your football-data.org plan.');
  if (!r.ok) throw new Error('Football data error ' + r.status);
  return r.json();
}

const ymd = d => d.toISOString().slice(0, 10);
const LIVE = ['IN_PLAY', 'PAUSED', 'LIVE'];

const slim = m => ({
  id: m.id, at: m.utcDate, status: m.status, minute: m.minute || null,
  comp: m.competition?.code, compName: COMP_NAMES[m.competition?.code] || m.competition?.name, emblem: m.competition?.emblem,
  home: m.homeTeam?.shortName || m.homeTeam?.name || 'TBC', homeCrest: m.homeTeam?.crest,
  away: m.awayTeam?.shortName || m.awayTeam?.name || 'TBC', awayCrest: m.awayTeam?.crest,
  hs: m.score?.fullTime?.home, as: m.score?.fullTime?.away,
  hth: m.score?.halfTime?.home, hta: m.score?.halfTime?.away,
});

// Matches from 3 days ago to 4 days ahead, split into live, results and fixtures.
async function matches() {
  const { token, comps } = await config();
  if (!token) return { ok: false, reason: 'token' };
  try {
    const now = new Date();
    const data = await cached('matches:' + comps.join(','), 60000, () =>
      api(`/matches?competitions=${comps.join(',')}&dateFrom=${ymd(new Date(now - 3 * 864e5))}&dateTo=${ymd(new Date(+now + 4 * 864e5))}`, token));
    const all = (data.matches || []).map(slim);
    return {
      ok: true,
      live: all.filter(m => LIVE.includes(m.status)),
      results: all.filter(m => m.status === 'FINISHED').sort((a, b) => new Date(b.at) - new Date(a.at)),
      fixtures: all.filter(m => ['SCHEDULED', 'TIMED'].includes(m.status)).sort((a, b) => new Date(a.at) - new Date(b.at)),
    };
  } catch (e) {
    return { ok: false, reason: 'error', msg: e.message };
  }
}

async function table(comp) {
  const { token } = await config();
  if (!token) return { ok: false, reason: 'token' };
  try {
    const d = await cached('table:' + comp, 30 * 60000, () => api(`/competitions/${comp}/standings`, token));
    const groups = (d.standings || []).filter(s => s.type === 'TOTAL').map(s => ({
      group: s.group ? s.group.replace(/_/g, ' ').replace(/\bGROUP\b/, 'Group') : null,
      rows: s.table.map(r => ({ pos: r.position, team: r.team.shortName || r.team.name, crest: r.team.crest, p: r.playedGames, w: r.won, d: r.draw, l: r.lost, gd: r.goalDifference, pts: r.points, form: r.form })),
    }));
    return { ok: true, groups };
  } catch (e) {
    return { ok: false, reason: 'error', msg: e.message };
  }
}

async function scorers(comp) {
  const { token } = await config();
  if (!token) return { ok: false, reason: 'token' };
  try {
    const d = await cached('scorers:' + comp, 60 * 60000, () => api(`/competitions/${comp}/scorers?limit=10`, token));
    return { ok: true, rows: (d.scorers || []).map(s => ({ name: s.player.name, team: s.team.shortName || s.team.name, crest: s.team.crest, goals: s.goals, assists: s.assists, played: s.playedMatches })) };
  } catch (e) {
    return { ok: false, reason: 'error', msg: e.message };
  }
}

// Official highlights from the leagues' YouTube channels (public RSS, no key needed).
const HIGHLIGHT = /highlight|résumé|resumen|sintesi|zusammenfassung|melhores momentos/i;
const unx = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

async function highlights() {
  const { channels } = await config();
  const lists = await Promise.all(channels.map(ch => cached('yt:' + ch, 15 * 60000, async () => {
    const r = await fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + ch, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('YouTube ' + r.status);
    const xml = await r.text();
    const channel = unx((xml.match(/<author>\s*<name>([^<]+)/) || [])[1] || '');
    return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => ({
      id: (e.match(/<yt:videoId>([\w-]{11})</) || [])[1],
      title: unx((e.match(/<title>([^<]*)</) || [])[1] || ''),
      at: (e.match(/<published>([^<]+)</) || [])[1],
      channel,
    })).filter(v => v.id && HIGHLIGHT.test(v.title));
  }).catch(() => [])));
  return lists.flat().sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 24);
}

module.exports = { matches, table, scorers, highlights, config, COMP_NAMES };
