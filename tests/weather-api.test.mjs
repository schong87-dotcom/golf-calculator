// api/weather.js 가 기상청 단기예보를 부르는 방식(주소, 인증키, 오류, 캐시)을 가짜 fetch 로 검증한다.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import handler from '../api/weather.js';

const raw = (name) => readFileSync(new URL(`./fixtures/weather/${name}`, import.meta.url), 'utf8');
const BODY = { '60,127': raw('kma-seoul-20261208-2000.json'), '89,91': raw('kma-daegu-20261208-2000.json') };
const NOW = new Date(Date.UTC(2026, 11, 8, 12, 13)); // KST 2026-12-08 21:13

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

const saved = process.env.KMA_SERVICE_KEY;
beforeEach(() => { process.env.KMA_SERVICE_KEY = 'abc+def/ghi=='; });
afterEach(() => {
  if (saved === undefined) delete process.env.KMA_SERVICE_KEY;
  else process.env.KMA_SERVICE_KEY = saved;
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
    assert.equal(calls.length, 2);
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
    assert.equal(calls.length, 2);
    for (const c of calls) assert.equal(new URL(c).searchParams.get('base_time'), '2300');
  });

  test('일반 인증키(Decoding)는 주소에 넣을 때 한 번 인코딩한다', async () => {
    const calls = [];
    await handler({}, makeRes(), { fetch: fakeFetch(calls), now: NOW });
    assert.match(calls[0], /serviceKey=abc%2Bdef%2Fghi%3D%3D&/);
  });

  test('이미 인코딩된 키(Encoding)는 두 번 인코딩하지 않는다', async () => {
    process.env.KMA_SERVICE_KEY = 'abc%2Bdef%2Fghi%3D%3D';
    const calls = [];
    await handler({}, makeRes(), { fetch: fakeFetch(calls), now: NOW });
    assert.match(calls[0], /serviceKey=abc%2Bdef%2Fghi%3D%3D&/);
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
