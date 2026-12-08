// 기상청 단기예보 응답을 「우산이 필요한가」로 요약하는 순수 함수 모음 (서버 함수 api/weather.js 가 쓴다)

// 격자는 기상청 격자 변환 공식(LCC, 5km)으로 시청 좌표를 바꾼 값이다.
// 서울시청 37.5665, 126.9780 → 60,127 / 대구시청 35.8714, 128.6014 → 89,91 (2026-12-08 계산)
export const CITIES = [
  { id: 'seoul', name: '서울', nx: 60, ny: 127 },
  { id: 'daegu', name: '대구', nx: 89, ny: 91 },
];

// 단기예보는 하루 8번(02, 05, ... 23시) 발표하고 발표 10분 뒤부터 조회된다
const BASE_HOURS = [2, 5, 8, 11, 14, 17, 20, 23];
const READY_MINUTES = 10;

export const LEVEL_LABEL = ['', '약한 비', '보통 비', '강한 비', '매우 강한 비'];

const pad = (n) => String(n).padStart(2, '0');

export function kstParts(date) {
  const k = new Date(date.getTime() + 9 * 3600 * 1000);
  return {
    ymd: `${k.getUTCFullYear()}${pad(k.getUTCMonth() + 1)}${pad(k.getUTCDate())}`,
    hour: k.getUTCHours(),
    minute: k.getUTCMinutes(),
  };
}

export function addDays(ymd, n) {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8) + n));
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

export function latestBase(now) {
  const { ymd, hour, minute } = kstParts(now);
  const mins = hour * 60 + minute;
  const ready = BASE_HOURS.filter(h => mins >= h * 60 + READY_MINUTES);
  if (!ready.length) return { baseDate: addDays(ymd, -1), baseTime: '2300' };
  return { baseDate: ymd, baseTime: `${pad(ready.at(-1))}00` };
}

// 1시간 강수량(PCP) 글자를 mm 숫자로. 「1mm 미만」은 0.5, 「30.0~50.0mm」와 「50.0mm 이상」은 아랫값
export function parsePcp(value) {
  if (value == null) return 0;
  const s = String(value).trim();
  if (!s || s === '강수없음') return 0;
  if (s.includes('미만')) return 0.5;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

// 기상청 시간당 강수량 구분: 3mm 미만 약한 비, 3~15 보통 비, 15 이상 강한 비, 30 이상 매우 강한 비
export function rainLevel(mm, wet) {
  if (!wet && !(mm > 0)) return 0;
  if (mm >= 30) return 4;
  if (mm >= 15) return 3;
  if (mm >= 3) return 2;
  return 1;
}

// 항목 목록을 시각별 한 줄로 묶는다
function hoursOf(items, date) {
  const map = new Map();
  for (const it of items) {
    if (it.fcstDate !== date) continue;
    const hour = Number(String(it.fcstTime).slice(0, 2));
    if (!map.has(hour)) map.set(hour, { hour });
    map.get(hour)[it.category] = it.fcstValue;
  }
  return [...map.values()]
    .filter(h => h.TMP != null || h.PTY != null)
    .sort((a, b) => a.hour - b.hour)
    .map(h => {
      const pty = Number(h.PTY ?? 0);
      const pcp = parsePcp(h.PCP);
      return {
        hour: h.hour,
        temp: h.TMP != null ? Number(h.TMP) : null,
        sky: Number(h.SKY ?? 1),
        pty,
        pop: Number(h.POP ?? 0),
        pcp,
        wet: pty !== 0 || pcp > 0,
      };
    });
}

function rangesOf(hours) {
  const out = [];
  for (const h of hours) {
    if (!h.wet) continue;
    const last = out.at(-1);
    if (last && last.end === h.hour - 1) last.end = h.hour;
    else out.push({ start: h.hour, end: h.hour });
  }
  return out;
}

// PTY 1 비, 2 비/눈, 3 눈, 4 소나기
function kindOf(wetHours) {
  const codes = new Set(wetHours.map(h => h.pty));
  if (codes.has(2) || (codes.has(3) && (codes.has(1) || codes.has(4)))) return 'mix';
  if (codes.has(3)) return 'snow';
  return 'rain';
}

function mode(values) {
  const count = new Map();
  for (const v of values) count.set(v, (count.get(v) || 0) + 1);
  let best = values[0];
  for (const [v, c] of count) if (c > count.get(best) || (c === count.get(best) && v > best)) best = v;
  return best;
}

export function summarizeDay(items, date, fromHour = 0) {
  const all = hoursOf(items, date);
  // 최저(06시)와 최고(15시) 기온은 남은 시간과 상관없이 그날 값으로 읽는다.
  // 02시 발표분에서 덧붙인 값은 그 시각의 다른 예보 줄이 없으므로 항목 목록에서 바로 찾는다
  const extreme = (category) => {
    const it = items.find(i => i.fcstDate === date && i.category === category);
    return it ? Number(it.fcstValue) : null;
  };
  const tmn = extreme('TMN');
  const tmx = extreme('TMX');
  const hours = all.filter(h => h.hour >= fromHour);
  if (!hours.length) return { date, empty: true };

  const wetHours = hours.filter(h => h.wet);
  const maxPcp = Math.max(0, ...hours.map(h => h.pcp));
  const umbrella = wetHours.length > 0;

  // 3시간 묶음(0~2시, 3~5시, ...). 묶음 안에서 가장 궂은 값을 남긴다
  const blocks = [];
  for (const h of hours) {
    let b = blocks.at(-1);
    if (!b || Math.floor(b.hour / 3) !== Math.floor(h.hour / 3)) {
      b = { hour: h.hour, temp: h.temp, sky: h.sky, pty: 0, pop: 0, pcp: 0, wet: false };
      blocks.push(b);
    }
    b.sky = Math.max(b.sky, h.sky);
    b.pop = Math.max(b.pop, h.pop);
    b.pcp = Math.max(b.pcp, h.pcp);
    if (h.wet) { b.wet = true; if (!b.pty) b.pty = h.pty; }
  }

  return {
    date,
    empty: false,
    umbrella,
    level: rainLevel(maxPcp, umbrella),
    kind: umbrella ? kindOf(wetHours) : null,
    maxPop: Math.max(...hours.map(h => h.pop)),
    maxPcp,
    rainRanges: rangesOf(hours),
    sky: mode(hours.map(h => h.sky)),
    now: { hour: hours[0].hour, temp: hours[0].temp },
    tmn,
    tmx,
    blocks,
  };
}

// 도시별 항목 목록 → 화면이 그대로 쓰는 응답
export function buildForecast(itemsByCity, now, base) {
  const { ymd, hour } = kstParts(now);
  const tomorrow = addDays(ymd, 1);
  return {
    ok: true,
    source: '기상청 단기예보 조회서비스',
    base: { date: base.baseDate, time: base.baseTime },
    generatedAt: now.toISOString(),
    today: ymd,
    tomorrow,
    cities: CITIES.map(c => ({
      id: c.id,
      name: c.name,
      days: {
        today: summarizeDay(itemsByCity[c.id], ymd, hour),
        tomorrow: summarizeDay(itemsByCity[c.id], tomorrow, 0),
      },
    })),
  };
}
