// 날씨 앱 서버 함수. 기상청 단기예보(공공데이터포털)를 서울과 대구 두 곳 불러 우산 판정 요약을 돌려준다.
// 인증키는 Vercel 환경변수 KMA_SERVICE_KEY 에만 두고 브라우저로 내보내지 않는다.
/* global process */
import { CITIES, latestBase, buildForecast } from '../src/weather/kma.js';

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
  try {
    const lists = await Promise.all(CITIES.map(async (city) => {
      const res = await fetchImpl(kmaUrl(key, city, base), { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return [city.id, itemsOf(await res.text())];
    }));
    response.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=600');
    return response.status(200).json(buildForecast(Object.fromEntries(lists), now, base));
  } catch (e) {
    response.setHeader('Cache-Control', 'no-store');
    return response.status(502).json({ ok: false, error: `기상청 응답 오류: ${e?.message || e}` });
  }
}
