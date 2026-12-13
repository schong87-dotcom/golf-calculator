// src/weather/air.js 가 에어코리아 시도별 실시간 측정정보를 도시 대표값(측정소 평균)과 등급으로 바꾸는 규칙을 검증한다.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { gradeOf, arcPct, summarizeSido, buildAir, AIR_ITEMS } from '../src/weather/air.js';

// 시도별 실시간 측정정보 한 줄(공공데이터포털 명세의 출력 항목 이름 그대로)
const row = (stationName, pm25, pm10, o3, extra = {}) => ({
  stationName, mangName: '도시대기', dataTime: '2026-12-13 21:00',
  pm25Value: pm25, pm10Value: pm10, o3Value: o3,
  pm25Flag: null, pm10Flag: null, o3Flag: null,
  ...extra,
});

describe('등급 기준(에어코리아 통합대기환경지수 농도 구간)', () => {
  // https://www.airkorea.or.kr/web/khaiInfo?pMENU_NO=129 표. PM2.5 0~15, 16~35, 36~75, 76~ / PM10 0~30, 31~80, 81~150, 151~
  // 오존 0~0.03, 0.0301~0.09, 0.0901~0.15, 0.1501~ (ppm)
  const cases = {
    pm25: [[0, 1], [15, 1], [16, 2], [35, 2], [36, 3], [75, 3], [76, 4], [200, 4]],
    pm10: [[0, 1], [30, 1], [31, 2], [80, 2], [81, 3], [150, 3], [151, 4], [400, 4]],
    o3: [[0, 1], [0.03, 1], [0.031, 2], [0.09, 2], [0.091, 3], [0.15, 3], [0.151, 4], [0.4, 4]],
  };
  for (const [item, list] of Object.entries(cases)) {
    test(`${item} 경계값`, () => {
      for (const [v, g] of list) assert.equal(gradeOf(item, v), g, `${item} ${v}`);
    });
  }

  test('항목 순서는 초미세먼지, 미세먼지, 오존이고 단위는 ㎍/㎥ 와 ppm', () => {
    assert.deepEqual(AIR_ITEMS.map(i => [i.key, i.name, i.unit]), [
      ['pm25', '초미세', '㎍/㎥'], ['pm10', '미세', '㎍/㎥'], ['o3', '오존', 'ppm'],
    ]);
  });
});

describe('게이지 원호 길이', () => {
  test('등급마다 원의 4분의 1씩, 같은 등급 안에서는 값에 비례한다', () => {
    assert.equal(arcPct('pm10', 15), 12.5);   // 좋음 0~30 의 가운데
    assert.equal(arcPct('pm10', 30), 25);
    assert.equal(arcPct('pm25', 25), 37.5);   // 보통 15~35 의 가운데
    assert.equal(arcPct('o3', 0.12), 62.5);   // 나쁨 0.09~0.15 의 가운데
  });
  test('값이 아주 작아도 점 하나는 보이고, 아무리 커도 한 바퀴를 넘지 않는다', () => {
    assert.equal(arcPct('pm25', 0), 3);
    assert.equal(arcPct('pm10', 9999), 100);
  });
  test('값이 클수록 원호가 길다', () => {
    const list = [5, 20, 40, 100, 200].map(v => arcPct('pm25', v));
    for (let i = 1; i < list.length; i++) assert.ok(list[i] > list[i - 1], list.join(','));
  });
});

describe('측정소 평균', () => {
  test('도시대기 측정소 값의 평균을 내고, 미세먼지는 정수로 오존은 소수 셋째 자리로 반올림한다', () => {
    const s = summarizeSido([
      row('중구', '20', '30', '0.010'),
      row('종로구', '21', '31', '0.012'),
      row('용산구', '23', '35', '0.014'),
    ]);
    assert.equal(s.stations, 3);
    assert.equal(s.dataTime, '2026-12-13 21:00');
    assert.deepEqual(s.pm25, { value: 21, grade: 2, label: '보통', pct: arcPct('pm25', 21) });
    assert.deepEqual(s.pm10, { value: 32, grade: 2, label: '보통', pct: arcPct('pm10', 32) });
    assert.deepEqual(s.o3, { value: 0.012, grade: 1, label: '좋음', pct: arcPct('o3', 0.012) });
  });

  test('도로변대기 같은 다른 측정망은 빼고 도시대기만 쓴다', () => {
    const s = summarizeSido([
      row('중구', '10', '20', '0.020'),
      row('청계천로', '90', '150', '0.002', { mangName: '도로변대기' }),
    ]);
    assert.equal(s.stations, 1);
    assert.equal(s.pm25.value, 10);
  });

  test('「-」, 빈 값, 상태 표시(점검및교정 등)가 붙은 값은 평균에서 뺀다', () => {
    const s = summarizeSido([
      row('중구', '-', '40', '0.020'),
      row('종로구', '30', '', '0.030', { o3Flag: '점검및교정' }),
      row('용산구', '10', '20', null),
    ]);
    assert.equal(s.pm25.value, 20);
    assert.equal(s.pm10.value, 30);
    assert.equal(s.o3.value, 0.02);
  });

  test('가장 최근 측정시각의 줄만 쓴다(늦게 들어온 측정소의 지난 시각 값은 섞지 않는다)', () => {
    const s = summarizeSido([
      row('중구', '20', '30', '0.010'),
      row('종로구', '80', '90', '0.100', { dataTime: '2026-12-13 20:00' }),
    ]);
    assert.equal(s.dataTime, '2026-12-13 21:00');
    assert.equal(s.stations, 1);
    assert.equal(s.pm25.value, 20);
  });

  test('측정망 이름이 없는 응답이면 모든 측정소를 쓴다', () => {
    const s = summarizeSido([row('a', '10', '20', '0.010', { mangName: undefined }), row('b', '20', '40', '0.020', { mangName: undefined })]);
    assert.equal(s.stations, 2);
    assert.equal(s.pm25.value, 15);
  });

  test('한 항목이 모든 측정소에서 비면 그 항목만 null', () => {
    const s = summarizeSido([row('중구', '20', '30', '-'), row('종로구', '22', '32', '-')]);
    assert.equal(s.o3, null);
    assert.equal(s.pm25.value, 21);
  });

  test('쓸 수 있는 줄이 하나도 없으면 null', () => {
    assert.equal(summarizeSido([]), null);
    assert.equal(summarizeSido([row('중구', '-', '-', '-')]), null);
  });
});

describe('두 도시 묶기', () => {
  test('서울과 대구를 도시 id 로 묶고 측정시각은 둘 중 늦은 것', () => {
    const air = buildAir({
      seoul: [row('중구', '21', '29', '0.010')],
      daegu: [row('수창동', '12', '25', '0.020', { dataTime: '2026-12-13 20:00' })],
    });
    assert.equal(air.ok, true);
    assert.equal(air.dataTime, '2026-12-13 21:00');
    assert.deepEqual(Object.keys(air.cities), ['seoul', 'daegu']);
    assert.equal(air.cities.seoul.pm25.label, '보통');
    assert.equal(air.cities.seoul.pm10.label, '좋음');
    assert.equal(air.cities.seoul.o3.label, '좋음');
    assert.equal(air.cities.daegu.pm25.value, 12);
  });

  test('한 도시만 실패하면 그 도시는 null 이고 나머지는 그대로', () => {
    const air = buildAir({ seoul: [row('중구', '21', '29', '0.010')], daegu: new Error('HTTP 500') });
    assert.equal(air.ok, true);
    assert.equal(air.cities.daegu, null);
    assert.equal(air.cities.seoul.pm25.value, 21);
  });

  test('두 도시 모두 실패하면 ok false 와 사유', () => {
    const air = buildAir({ seoul: new Error('SERVICE_KEY_IS_NOT_REGISTERED_ERROR'), daegu: new Error('SERVICE_KEY_IS_NOT_REGISTERED_ERROR') });
    assert.equal(air.ok, false);
    assert.match(air.error, /SERVICE_KEY_IS_NOT_REGISTERED_ERROR/);
  });
});
