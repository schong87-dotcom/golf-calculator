// api/weather.js 가 기상청 단기예보와 에어코리아 대기질을 부르는 방식(주소, 인증키, 오류, 캐시)을 가짜 fetch 로 검증한다.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import handler from '../api/weather.js';

const raw = (name) => readFileSync(new URL(`./fixtures/weather/${name}`, import.meta.url), 'utf8');
const BODY = { '60,127': raw('kma-seoul-20261208-2000.json'), '89,91': raw('kma-daegu-20261208-2000.json') };
const NOW = new Date(Date.UTC(2026, 11, 8, 12, 13)); // KST 2026-12-08 21:13

// 에어코리아 시도별 실시간 측정정보 합성 응답(공공데이터포털 명세의 항목 이름, JSON 의 items 는 배열)
const station = (stationName, pm25Value, pm10Value, o3Value, mangName = '도시대기') => ({
  stationName, mangName, dataTime: '2026-12-08 21:00', pm25Value, pm10Value, o3Value, pm25Flag: null, pm10Flag: null, o3Flag: null,
});
const AIR = {
  서울: [station('중구', '20', '28', '0.010'), station('종로구', '22', '30', '0.012'), station('청계천로', '60', '90', '0.002', '도로변대기')],
  대구: [station('수창동', '40', '85', '0.031'), station('이현동', '42', '87', '0.033')],
};
const airBody = (sido) => JSON.stringify({ response: { header: { resultCode: '00', resultMsg: 'NORMAL_CODE' }, body: { totalCount: AIR[sido].length, items: AIR[sido] } } });
const isAir = (url) => new URL(url).pathname.startsWith('/B552584/');
const kmaCalls = (calls) => calls.filter(c => !isAir(c));
const airCalls = (calls) => calls.filter(isAir);

function makeRes() {
  const out = { headers: {} };
  return {
    setHeader(k, v) { out.headers[k.toLowerCase()] = v; return this; },
    status(code) { out.code = code; return this; },
    json(body) { out.body = body; return out; },
    get result() { return out; },
  };
}

function fakeFetch(calls, override) {
  return async (url) => {
    calls.push(String(url));
    if (override) return override(url);
    const u = new URL(url);
    if (isAir(url)) return new Response(airBody(u.searchParams.get('sidoName')), { status: 200 });
    return new Response(BODY[`${u.searchParams.get('nx')},${u.searchParams.get('ny')}`], { status: 200 });
  };
}

// 오늘(12월 8일) 02시 발표분 가운데 최저와 최고만 담은 합성 응답. 서울 2도와 9도, 대구 4도와 13도
const EARLY = {
  '60,127': [['TMN', '0600', '2.0'], ['TMX', '1500', '9.0']],
  '89,91': [['TMN', '0600', '4.0'], ['TMX', '1500', '13.0']],
};
function withEarly() {
  return (url) => {
    const u = new URL(url);
    const grid = `${u.searchParams.get('nx')},${u.searchParams.get('ny')}`;
    if (u.searchParams.get('base_time') !== '0200') return new Response(BODY[grid], { status: 200 });
    const item = EARLY[grid].map(([category, fcstTime, fcstValue]) => (
      { baseDate: '20261208', baseTime: '0200', category, fcstDate: '20261208', fcstTime, fcstValue }));
    return new Response(JSON.stringify({ response: { header: { resultCode: '00', resultMsg: 'NORMAL_SERVICE' }, body: { items: { item } } } }), { status: 200 });
  };
}

const saved = { KMA_SERVICE_KEY: process.env.KMA_SERVICE_KEY, AIRKOREA_SERVICE_KEY: process.env.AIRKOREA_SERVICE_KEY };
beforeEach(() => { process.env.KMA_SERVICE_KEY = 'abc+def/ghi=='; delete process.env.AIRKOREA_SERVICE_KEY; });
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('날씨 서버 함수', () => {
  test('서울과 대구 단기예보를 최신 발표시각으로 한 번씩 부른다', async () => {
    const calls = [];
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch(calls), now: NOW });
    assert.equal(res.result.code, 200);
    // 20시 발표분에는 오늘 최저와 최고가 없어 02시 발표분을 더 부르므로, 최신 발표분 호출만 센다
    const latest = calls.filter(c => new URL(c).searchParams.get('base_time') === '2000');
    assert.equal(latest.length, 2);
    for (const call of latest) {
      const u = new URL(call);
      assert.equal(u.origin + u.pathname, 'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getVilageFcst');
      assert.equal(u.searchParams.get('dataType'), 'JSON');
      assert.equal(u.searchParams.get('base_date'), '20261208');
      assert.equal(u.searchParams.get('base_time'), '2000');
      assert.equal(u.searchParams.get('numOfRows'), '1000');
    }
    assert.deepEqual(latest.map(c => new URL(c).searchParams.get('nx') + ',' + new URL(c).searchParams.get('ny')), ['60,127', '89,91']);
    assert.deepEqual(res.result.body.cities.map(c => c.days.tomorrow.umbrella), [true, true]);
  });

  test('오늘 최저와 최고가 최신 발표분에 없으면 오늘 02시 발표분을 도시마다 한 번 더 불러 채운다', async () => {
    const calls = [];
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch(calls, withEarly()), now: NOW });
    assert.equal(res.result.code, 200);
    const early = calls.filter(c => new URL(c).searchParams.get('base_time') === '0200');
    assert.equal(early.length, 2);
    for (const c of early) assert.equal(new URL(c).searchParams.get('base_date'), '20261208');
    const today = res.result.body.cities.map(c => [c.days.today.tmn, c.days.today.tmx]);
    assert.deepEqual(today, [[2, 9], [4, 13]]);
    // 내일 값과 오늘 나머지 예보는 최신 발표분 그대로다
    assert.deepEqual(res.result.body.cities.map(c => [c.days.tomorrow.tmn, c.days.tomorrow.tmx]), [[5, 7], [7, 8]]);
    assert.deepEqual(res.result.body.cities[0].days.today.now, { hour: 21, temp: 7 });
  });

  test('최신 발표분에 오늘 최저와 최고가 다 있으면 02시 발표분을 부르지 않는다', async () => {
    const calls = [];
    const full = (u) => {
      const j = JSON.parse(BODY[`${u.searchParams.get('nx')},${u.searchParams.get('ny')}`]);
      j.response.body.items.item.push(
        { fcstDate: '20261208', fcstTime: '0600', category: 'TMN', fcstValue: '1.0' },
        { fcstDate: '20261208', fcstTime: '1500', category: 'TMX', fcstValue: '8.0' },
      );
      return new Response(JSON.stringify(j), { status: 200 });
    };
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch(calls, (url) => full(new URL(url))), now: NOW });
    assert.equal(kmaCalls(calls).length, 2);
    assert.deepEqual(res.result.body.cities.map(c => [c.days.today.tmn, c.days.today.tmx]), [[1, 8], [1, 8]]);
  });

  test('02시 발표분을 못 불러와도 나머지 예보는 200 으로 돌려준다', async () => {
    const res = makeRes();
    const fail = (url) => (new URL(url).searchParams.get('base_time') === '0200'
      ? new Response('busy', { status: 500 })
      : new Response(BODY[`${new URL(url).searchParams.get('nx')},${new URL(url).searchParams.get('ny')}`], { status: 200 }));
    await handler({}, res, { fetch: fakeFetch([], fail), now: NOW });
    assert.equal(res.result.code, 200);
    assert.deepEqual(res.result.body.cities.map(c => [c.days.today.tmn, c.days.today.tmx]), [[null, null], [null, null]]);
    assert.deepEqual(res.result.body.cities.map(c => c.days.tomorrow.umbrella), [true, true]);
  });

  test('2시 10분 전(전날 23시 발표분을 쓰는 동안)에는 아직 없는 오늘 02시 발표분을 부르지 않는다', async () => {
    const calls = [];
    const noExtremes = (url) => {
      const u = new URL(url);
      const j = JSON.parse(BODY[`${u.searchParams.get('nx')},${u.searchParams.get('ny')}`]);
      j.response.body.items.item = j.response.body.items.item.filter(i => i.category !== 'TMN' && i.category !== 'TMX');
      return new Response(JSON.stringify(j), { status: 200 });
    };
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch(calls, noExtremes), now: new Date(Date.UTC(2026, 11, 8, 16, 30)) }); // KST 12-09 01:30
    assert.equal(res.result.code, 200);
    assert.equal(kmaCalls(calls).length, 2);
    for (const c of kmaCalls(calls)) assert.equal(new URL(c).searchParams.get('base_time'), '2300');
  });

  test('일반 인증키(Decoding)는 주소에 넣을 때 한 번 인코딩한다', async () => {
    const calls = [];
    await handler({}, makeRes(), { fetch: fakeFetch(calls), now: NOW });
    assert.match(kmaCalls(calls)[0], /serviceKey=abc%2Bdef%2Fghi%3D%3D&/);
  });

  test('이미 인코딩된 키(Encoding)는 두 번 인코딩하지 않는다', async () => {
    process.env.KMA_SERVICE_KEY = 'abc%2Bdef%2Fghi%3D%3D';
    const calls = [];
    await handler({}, makeRes(), { fetch: fakeFetch(calls), now: NOW });
    assert.match(kmaCalls(calls)[0], /serviceKey=abc%2Bdef%2Fghi%3D%3D&/);
  });

  test('성공 응답은 10분 동안 CDN 캐시에 둔다', async () => {
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch([]), now: NOW });
    assert.match(res.result.headers['cache-control'], /s-maxage=600/);
  });

  test('인증키가 없으면 500 과 함께 설정 방법을 알린다', async () => {
    delete process.env.KMA_SERVICE_KEY;
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch([]), now: NOW });
    assert.equal(res.result.code, 500);
    assert.equal(res.result.body.ok, false);
    assert.match(res.result.body.error, /KMA_SERVICE_KEY/);
    assert.equal(res.result.headers['cache-control'], 'no-store');
  });

  test('기상청이 등록되지 않은 키라고 답하면 502 와 그 사유를 돌려준다', async () => {
    const res = makeRes();
    const err = JSON.stringify({ OpenAPI_ServiceResponse: { cmmMsgHeader: { errMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR', returnAuthMsg: '등록되지 않은 서비스키', returnReasonCode: '30' } } });
    await handler({}, res, { fetch: fakeFetch([], () => new Response(err, { status: 200 })), now: NOW });
    assert.equal(res.result.code, 502);
    assert.match(res.result.body.error, /등록되지 않은 서비스키/);
    assert.equal(res.result.headers['cache-control'], 'no-store');
  });

  test('결과코드가 00 이 아니면 502 와 결과메시지를 돌려준다', async () => {
    const res = makeRes();
    const err = JSON.stringify({ response: { header: { resultCode: '03', resultMsg: 'NO_DATA' } } });
    await handler({}, res, { fetch: fakeFetch([], () => new Response(err, { status: 200 })), now: NOW });
    assert.equal(res.result.code, 502);
    assert.match(res.result.body.error, /NO_DATA/);
  });

  test('XML 오류 응답도 사유를 읽어 낸다', async () => {
    const res = makeRes();
    const xml = '<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg><returnAuthMsg>LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR</returnAuthMsg></cmmMsgHeader></OpenAPI_ServiceResponse>';
    await handler({}, res, { fetch: fakeFetch([], () => new Response(xml, { status: 200 })), now: NOW });
    assert.equal(res.result.code, 502);
    assert.match(res.result.body.error, /LIMITED_NUMBER/);
  });

  test('네트워크가 끊기면 502', async () => {
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch([], () => { throw new Error('fetch failed'); }), now: NOW });
    assert.equal(res.result.code, 502);
    assert.match(res.result.body.error, /fetch failed/);
  });
});

describe('대기질(에어코리아)', () => {
  test('서울과 대구를 시도별 실시간 측정정보로 한 번씩 불러 도시대기 측정소 평균을 돌려준다', async () => {
    const calls = [];
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch(calls), now: NOW });
    assert.equal(res.result.code, 200);
    const air = airCalls(calls);
    assert.equal(air.length, 2);
    for (const call of air) {
      const u = new URL(call);
      assert.equal(u.origin + u.pathname, 'https://apis.data.go.kr/B552584/ArpltnInforInqireSvc/getCtprvnRltmMesureDnsty');
      assert.equal(u.searchParams.get('returnType'), 'json');
      assert.equal(u.searchParams.get('numOfRows'), '100');
      assert.equal(u.searchParams.get('ver'), '1.4');
      assert.match(call, /serviceKey=abc%2Bdef%2Fghi%3D%3D&/);
    }
    assert.deepEqual(air.map(c => new URL(c).searchParams.get('sidoName')), ['서울', '대구']);
    const body = res.result.body;
    assert.equal(body.ok, true);
    assert.equal(body.air.ok, true);
    assert.equal(body.air.dataTime, '2026-12-08 21:00');
    // 서울은 도로변대기(청계천로)를 빼고 중구와 종로구 평균
    assert.deepEqual(body.air.cities.seoul.pm25, { value: 21, grade: 2, label: '보통', pct: body.air.cities.seoul.pm25.pct });
    assert.equal(body.air.cities.seoul.pm10.value, 29);
    assert.equal(body.air.cities.seoul.pm10.label, '좋음');
    assert.equal(body.air.cities.seoul.o3.value, 0.011);
    assert.equal(body.air.cities.daegu.pm25.label, '나쁨');
    assert.equal(body.air.cities.daegu.pm10.label, '나쁨');
    assert.equal(body.air.cities.daegu.o3.label, '보통');
  });

  test('AIRKOREA_SERVICE_KEY 가 있으면 대기질에는 그 키를 쓰고, 기상청에는 KMA_SERVICE_KEY 를 그대로 쓴다', async () => {
    process.env.AIRKOREA_SERVICE_KEY = 'air+key==';
    const calls = [];
    await handler({}, makeRes(), { fetch: fakeFetch(calls), now: NOW });
    assert.equal(airCalls(calls).length, 2);
    for (const c of airCalls(calls)) assert.match(c, /serviceKey=air%2Bkey%3D%3D&/);
    for (const c of kmaCalls(calls)) assert.match(c, /serviceKey=abc%2Bdef%2Fghi%3D%3D&/);
  });

  test('에어코리아가 등록되지 않은 키라고 답해도 날씨는 200 으로 나오고 대기질만 ok false 와 사유', async () => {
    const xml = '<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg></cmmMsgHeader></OpenAPI_ServiceResponse>';
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch([], (url) => (isAir(url)
      ? new Response(xml, { status: 200 })
      : new Response(BODY[`${new URL(url).searchParams.get('nx')},${new URL(url).searchParams.get('ny')}`], { status: 200 }))), now: NOW });
    assert.equal(res.result.code, 200);
    assert.equal(res.result.body.ok, true);
    assert.deepEqual(res.result.body.cities.map(c => c.days.tomorrow.umbrella), [true, true]);
    assert.equal(res.result.body.air.ok, false);
    assert.match(res.result.body.air.error, /SERVICE_KEY_IS_NOT_REGISTERED_ERROR/);
  });

  test('에어코리아가 HTTP 오류를 내거나 연결이 끊겨도 날씨는 200', async () => {
    for (const bad of [() => new Response('Unauthorized', { status: 401 }), () => { throw new Error('fetch failed'); }]) {
      const res = makeRes();
      await handler({}, res, { fetch: fakeFetch([], (url) => (isAir(url)
        ? bad()
        : new Response(BODY[`${new URL(url).searchParams.get('nx')},${new URL(url).searchParams.get('ny')}`], { status: 200 }))), now: NOW });
      assert.equal(res.result.code, 200);
      assert.equal(res.result.body.air.ok, false);
      assert.ok(res.result.body.air.error);
    }
  });

  test('활용신청을 안 한 API 라 403 이 오면 본문의 사유(등록되지 않은 서비스키)를 함께 담는다', async () => {
    // 2026-12-13 실측: 등록되지 않은 키로 부르면 HTTP 403 과 이 JSON 본문이 온다
    const body403 = JSON.stringify({ OpenAPI_ServiceResponse: { cmmMsgHeader: { errMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR', returnAuthMsg: '등록되지 않은 서비스키', returnReasonCode: '30' } } });
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch([], (url) => (isAir(url)
      ? new Response(body403, { status: 403 })
      : new Response(BODY[`${new URL(url).searchParams.get('nx')},${new URL(url).searchParams.get('ny')}`], { status: 200 }))), now: NOW });
    assert.equal(res.result.code, 200);
    assert.equal(res.result.body.air.ok, false);
    assert.match(res.result.body.air.error, /HTTP 403/);
    assert.match(res.result.body.air.error, /등록되지 않은 서비스키/);
  });

  test('대구만 실패하면 서울 대기질은 그대로 나온다', async () => {
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch([], (url) => {
      const u = new URL(url);
      if (isAir(url)) return u.searchParams.get('sidoName') === '대구' ? new Response('busy', { status: 500 }) : new Response(airBody('서울'), { status: 200 });
      return new Response(BODY[`${u.searchParams.get('nx')},${u.searchParams.get('ny')}`], { status: 200 });
    }), now: NOW });
    assert.equal(res.result.body.air.ok, true);
    assert.equal(res.result.body.air.cities.daegu, null);
    assert.equal(res.result.body.air.cities.seoul.pm25.value, 21);
  });

  // 2026-12-14 운영에서 에어코리아가 8초를 넘겨 실패한 응답이 성공 응답처럼 CDN 에 10분(+10분) 남아 화면에 「불러오지 못했습니다」가 계속 떴다
  test('대기질이 실패하면 응답을 CDN 에 캐시하지 않아 다음 요청이 다시 불러온다', async () => {
    const timeout = () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch([], (url) => (isAir(url)
      ? timeout()
      : new Response(BODY[`${new URL(url).searchParams.get('nx')},${new URL(url).searchParams.get('ny')}`], { status: 200 }))), now: NOW });
    assert.equal(res.result.code, 200);
    assert.equal(res.result.body.air.ok, false);
    assert.match(res.result.body.air.error, /timeout/);
    assert.equal(res.result.headers['cache-control'], 'no-store');
  });

  test('한 도시만 실패해도 캐시하지 않는다', async () => {
    const res = makeRes();
    await handler({}, res, { fetch: fakeFetch([], (url) => {
      const u = new URL(url);
      if (isAir(url)) return u.searchParams.get('sidoName') === '대구' ? new Response('busy', { status: 500 }) : new Response(airBody('서울'), { status: 200 });
      return new Response(BODY[`${u.searchParams.get('nx')},${u.searchParams.get('ny')}`], { status: 200 });
    }), now: NOW });
    assert.equal(res.result.body.air.cities.daegu, null);
    assert.equal(res.result.headers['cache-control'], 'no-store');
  });
});

describe('Vercel 설정', () => {
  // 함수가 기본값 iad1(미국 동부)에서 돌면 공공데이터포털(한국)까지 오가는 데만 몇 초가 들어 에어코리아가 8초 제한을 넘겼다
  test('날씨 함수는 공공데이터포털과 가까운 서울(icn1)에서 돈다', () => {
    const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
    assert.deepEqual(config.functions?.['api/weather.js']?.regions, ['icn1']);
  });
});
