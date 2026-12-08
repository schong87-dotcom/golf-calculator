// 날씨 앱 서버 함수. 기상청 단기예보(공공데이터포털)를 서울과 대구 두 곳 불러 우산 판정 요약을 돌려준다.
// 인증키는 Vercel 환경변수 KMA_SERVICE_KEY 에만 두고 브라우저로 내보내지 않는다.
/* global process */
import { CITIES, latestBase, buildForecast, kstParts } from '../src/weather/kma.js';

const ENDPOINT = 'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getVilageFcst';

// 공공데이터포털은 일반 인증키(Decoding)와 인코딩된 키(Encoding)를 함께 준다. 어느 쪽을 넣어도 되게 한다.
const encodeKey = (key) => (key.includes('%') ? key : encodeURIComponent(key));

export function kmaUrl(key, city, base) {
  const q = new URLSearchParams({
    pageNo: '1',
    numOfRows: '1000', // 오늘과 내일이 앞쪽에 오고 이 안에 다 들어간다(02시 발표분도 약 550줄)
    dataType: 'JSON',
    base_date: base.baseDate,
    base_time: base.baseTime,
    nx: String(city.nx),
    ny: String(city.ny),
  });
  return `${ENDPOINT}?serviceKey=${encodeKey(key)}&${q}`;
}

// 기상청 응답에서 항목 목록을 꺼낸다. 오류면 사유를 담은 Error 를 던진다.
function itemsOf(text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    const reason = text.match(/<returnAuthMsg>([^<]+)</)?.[1] || text.match(/<errMsg>([^<]+)</)?.[1] || text.slice(0, 120);
    throw new Error(reason);
  }
  const auth = j.OpenAPI_ServiceResponse?.cmmMsgHeader;
  if (auth) throw new Error(auth.returnAuthMsg || auth.errMsg);
  const header = j.response?.header;
  if (header?.resultCode !== '00') throw new Error(`${header?.resultCode ?? '?'} ${header?.resultMsg ?? '알 수 없는 응답'}`);
  return j.response.body?.items?.item ?? [];
}

async function fetchItems(fetchImpl, key, city, base) {
  const res = await fetchImpl(kmaUrl(key, city, base), { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return itemsOf(await res.text());
}

// 최신 발표분에는 오늘 최저(TMN)나 최고(TMX)가 빠질 때가 있다. 2026-12-09 운영 5시 발표분에 TMN 이 없었고,
// 12-08 20시 발표 표본에는 둘 다 없었다. 같은 날 02시 발표분에는 둘 다 있었다(운영 화면 최저 5 최고 7).
// 그래서 오늘 값이 없으면 오늘 02시 발표분에서 그 값만 가져와 덧붙인다. 못 가져와도 나머지 예보는 그대로 낸다.
async function fillTodayExtremes(fetchImpl, key, city, base, today, items) {
  if (base.baseDate !== today || base.baseTime === '0200') return items;
  const has = (category) => items.some(i => i.fcstDate === today && i.category === category);
  const missing = ['TMN', 'TMX'].filter(c => !has(c));
  if (!missing.length) return items;
  try {
    const early = await fetchItems(fetchImpl, key, city, { baseDate: today, baseTime: '0200' });
    return [...items, ...early.filter(i => i.fcstDate === today && missing.includes(i.category))];
  } catch {
    return items;
  }
}

export default async function handler(_request, response, deps = {}) {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? new Date();
  const key = process.env.KMA_SERVICE_KEY;

  if (!key) {
    response.setHeader('Cache-Control', 'no-store');
    return response.status(500).json({
      ok: false,
      error: 'KMA_SERVICE_KEY 환경변수가 없습니다. 공공데이터포털 「기상청_단기예보 조회서비스」 인증키를 넣어 주세요.',
    });
  }

  const base = latestBase(now);
  const today = kstParts(now).ymd;
  try {
    const lists = await Promise.all(CITIES.map(async (city) => {
      const items = await fetchItems(fetchImpl, key, city, base);
      return [city.id, await fillTodayExtremes(fetchImpl, key, city, base, today, items)];
    }));
    response.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=600');
    return response.status(200).json(buildForecast(Object.fromEntries(lists), now, base));
  } catch (e) {
    response.setHeader('Cache-Control', 'no-store');
    return response.status(502).json({ ok: false, error: `기상청 응답 오류: ${e?.message || e}` });
  }
}
