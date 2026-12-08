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
    assert.equal(calls.length, 2);
    for (const call of calls) {
      const u = new URL(call);
      assert.equal(u.origin + u.pathname, 'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getVilageFcst');
      assert.equal(u.searchParams.get('dataType'), 'JSON');
      assert.equal(u.searchParams.get('base_date'), '20261208');
      assert.equal(u.searchParams.get('base_time'), '2000');
      assert.equal(u.searchParams.get('numOfRows'), '1000');
    }
    assert.deepEqual(calls.map(c => new URL(c).searchParams.get('nx') + ',' + new URL(c).searchParams.get('ny')), ['60,127', '89,91']);
    assert.deepEqual(res.result.body.cities.map(c => c.days.tomorrow.umbrella), [true, true]);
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
