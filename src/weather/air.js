// 에어코리아 시도별 실시간 측정정보를 도시 대표값(도시대기 측정소 평균)과 등급, 게이지 길이로 바꾸는 순수 함수 모음 (api/weather.js 가 쓴다)

// 등급 경계는 에어코리아 통합대기환경지수 농도 구간이다(https://www.airkorea.or.kr/web/khaiInfo?pMENU_NO=129, 2026-12-13 확인).
// 좋음, 보통, 나쁨의 윗값. 이 값을 넘으면 매우나쁨. 넷째 값은 게이지를 한 바퀴 채우는 값으로, 매우나쁨 시작값의 약 두 배로 잡았다
export const AIR_ITEMS = [
  { key: 'pm25', field: 'pm25Value', flag: 'pm25Flag', name: '초미세', unit: '㎍/㎥', bands: [15, 35, 75, 150], digits: 0 },
  { key: 'pm10', field: 'pm10Value', flag: 'pm10Flag', name: '미세', unit: '㎍/㎥', bands: [30, 80, 150, 300], digits: 0 },
  { key: 'o3', field: 'o3Value', flag: 'o3Flag', name: '오존', unit: 'ppm', bands: [0.03, 0.09, 0.15, 0.3], digits: 3 },
];
const ITEM = Object.fromEntries(AIR_ITEMS.map(i => [i.key, i]));

export const GRADE_LABEL = ['', '좋음', '보통', '나쁨', '매우나쁨'];

export function gradeOf(key, value) {
  const [good, normal, bad] = ITEM[key].bands;
  if (value <= good) return 1;
  if (value <= normal) return 2;
  if (value <= bad) return 3;
  return 4;
}

// 원 둘레를 100 으로 보고 칠할 길이. 등급마다 4분의 1씩, 같은 등급 안에서는 값에 비례한다
export function arcPct(key, value) {
  const bands = ITEM[key].bands;
  const g = gradeOf(key, value);
  const lo = g === 1 ? 0 : bands[g - 2];
  const hi = bands[g - 1];
  const pct = ((g - 1) + (value - lo) / (hi - lo)) * 25;
  return Math.round(Math.min(100, Math.max(3, pct)) * 10) / 10;
}

const round = (v, digits) => Math.round(v * 10 ** digits) / 10 ** digits;

// 「-」, 빈 값, 상태 표시(점검및교정, 장비점검, 자료이상, 통신장애)가 붙은 값은 쓰지 않는다
function valueOf(row, item) {
  if (row[item.flag]) return null;
  const raw = row[item.field];
  if (raw == null || raw === '' || raw === '-') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

// 한 시도의 측정소 목록 → { dataTime, stations, pm25, pm10, o3 }. 쓸 값이 하나도 없으면 null
export function summarizeSido(rows) {
  const list = Array.isArray(rows) ? rows : [];
  // 도로변대기, 교외대기 등은 빼고 도시대기만. 측정망 이름이 없는 응답이면 모두 쓴다
  const city = list.some(r => r.mangName) ? list.filter(r => r.mangName === '도시대기') : list;
  const latest = city.map(r => r.dataTime).filter(Boolean).sort().at(-1);
  const used = city.filter(r => r.dataTime === latest);
  if (!used.length) return null;

  const out = { dataTime: latest, stations: used.length };
  for (const item of AIR_ITEMS) {
    const values = used.map(r => valueOf(r, item)).filter(v => v != null);
    if (!values.length) { out[item.key] = null; continue; }
    const value = round(values.reduce((a, b) => a + b, 0) / values.length, item.digits);
    const grade = gradeOf(item.key, value);
    out[item.key] = { value, grade, label: GRADE_LABEL[grade], pct: arcPct(item.key, value) };
  }
  if (AIR_ITEMS.every(i => out[i.key] == null)) return null;
  return out;
}

// 도시 id → 측정소 목록(또는 실패했으면 Error) 를 화면이 그대로 쓰는 대기질 응답으로
export function buildAir(rowsByCity) {
  const cities = {};
  const errors = [];
  for (const [id, rows] of Object.entries(rowsByCity)) {
    if (rows instanceof Error) { cities[id] = null; errors.push(rows.message); continue; }
    cities[id] = summarizeSido(rows);
    if (!cities[id]) errors.push('측정값 없음');
  }
  const times = Object.values(cities).filter(Boolean).map(c => c.dataTime).sort();
  if (!times.length) return { ok: false, error: errors[0] || '측정값 없음' };
  return { ok: true, source: '에어코리아 시도별 실시간 측정정보', dataTime: times.at(-1), cities };
}
