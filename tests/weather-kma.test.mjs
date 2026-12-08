// 날씨 앱의 기상청 단기예보 해석 규칙(발표시각, 강수량 읽기, 우산 판정, 비의 세기)을 검증한다.
// 실제 응답 표본은 tests/fixtures/weather/ 에 있는 2026-12-08 20시 발표분(서울 60,127 / 대구 89,91)이다.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  CITIES, latestBase, parsePcp, rainLevel, summarizeDay, buildForecast, kstParts,
} from '../src/weather/kma.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/weather/${name}`, import.meta.url), 'utf8'))
  .response.body.items.item;
const SEOUL = fixture('kma-seoul-20261208-2000.json');
const DAEGU = fixture('kma-daegu-20261208-2000.json');

// KST 시각을 UTC Date 로 만든다
const kst = (y, mo, d, h, mi) => new Date(Date.UTC(y, mo - 1, d, h - 9, mi));

describe('도시와 격자', () => {
  test('서울(시청 60,127)과 대구(시청 89,91) 두 곳이다', () => {
    assert.deepEqual(CITIES.map(c => [c.id, c.name, c.nx, c.ny]), [
      ['seoul', '서울', 60, 127],
      ['daegu', '대구', 89, 91],
    ]);
  });
});

describe('발표시각 고르기 (하루 8번, 발표 10분 뒤부터 조회)', () => {
  test('21시 13분이면 오늘 20시 발표분', () => {
    assert.deepEqual(latestBase(kst(2026, 12, 8, 21, 13)), { baseDate: '20261208', baseTime: '2000' });
  });
  test('20시 9분이면 아직 20시 발표분이 없어 17시 발표분', () => {
    assert.deepEqual(latestBase(kst(2026, 12, 8, 20, 9)), { baseDate: '20261208', baseTime: '1700' });
  });
  test('2시 10분이면 오늘 2시 발표분', () => {
    assert.deepEqual(latestBase(kst(2026, 12, 8, 2, 10)), { baseDate: '20261208', baseTime: '0200' });
  });
  test('2시 9분이면 전날 23시 발표분', () => {
    assert.deepEqual(latestBase(kst(2026, 12, 8, 2, 9)), { baseDate: '20261207', baseTime: '2300' });
  });
  test('1월 1일 0시 30분이면 전년 12월 31일 23시 발표분', () => {
    assert.deepEqual(latestBase(kst(2027, 1, 1, 0, 30)), { baseDate: '20261231', baseTime: '2300' });
  });
  test('서버 시계가 UTC 여도 한국 시각으로 센다', () => {
    assert.deepEqual(kstParts(new Date('2026-12-08T15:30:00Z')), { ymd: '20261209', hour: 0, minute: 30 });
  });
});

describe('1시간 강수량(PCP) 글자 읽기', () => {
  test('강수없음과 0은 0mm', () => {
    assert.equal(parsePcp('강수없음'), 0);
    assert.equal(parsePcp('0'), 0);
    assert.equal(parsePcp(undefined), 0);
  });
  test('1mm 미만은 0.5mm로 본다', () => {
    assert.equal(parsePcp('1mm 미만'), 0.5);
    assert.equal(parsePcp('1.0mm 미만'), 0.5);
  });
  test('숫자 mm는 그 값', () => {
    assert.equal(parsePcp('2.0mm'), 2);
    assert.equal(parsePcp('12.5mm'), 12.5);
  });
  test('구간과 이상은 아랫값', () => {
    assert.equal(parsePcp('30.0~50.0mm'), 30);
    assert.equal(parsePcp('50.0mm 이상'), 50);
  });
});

describe('비의 세기 단계 (기상청 시간당 강수량 기준)', () => {
  test('비가 없으면 0단계', () => assert.equal(rainLevel(0, false), 0));
  test('강수형태만 있고 양이 없어도 1단계', () => assert.equal(rainLevel(0, true), 1));
  test('3mm 미만 약한 비 1, 3~15 보통 비 2, 15~30 강한 비 3, 30 이상 매우 강한 비 4', () => {
    assert.deepEqual([0.5, 2.9, 3, 14.9, 15, 29.9, 30, 50].map(mm => rainLevel(mm, true)), [1, 1, 2, 2, 3, 3, 4, 4]);
  });
});

describe('실제 표본으로 하루 요약', () => {
  test('서울 오늘(21시부터): 우산 필요 없음, 강수확률 30%, 21시 7도', () => {
    const d = summarizeDay(SEOUL, '20261208', 21);
    assert.equal(d.umbrella, false);
    assert.equal(d.level, 0);
    assert.equal(d.maxPop, 30);
    assert.deepEqual(d.now, { hour: 21, temp: 7 });
    assert.equal(d.sky, 4);
    assert.deepEqual(d.rainRanges, []);
  });
  test('서울 내일: 우산 필요, 약한 비, 8~12시와 19~23시, 최저 5 최고 7', () => {
    const d = summarizeDay(SEOUL, '20261209', 0);
    assert.equal(d.umbrella, true);
    assert.equal(d.level, 1);
    assert.equal(d.kind, 'rain');
    assert.equal(d.maxPop, 60);
    assert.equal(d.maxPcp, 0.5);
    assert.deepEqual(d.rainRanges, [{ start: 8, end: 12 }, { start: 19, end: 23 }]);
    assert.equal(d.tmn, 5);
    assert.equal(d.tmx, 7);
  });
  test('최저와 최고는 그 시각의 다른 예보 줄이 없어도 읽는다 (02시 발표분에서 덧붙인 값)', () => {
    const extra = [
      { category: 'TMN', fcstDate: '20261208', fcstTime: '0600', fcstValue: '-3.0' },
      { category: 'TMX', fcstDate: '20261208', fcstTime: '1500', fcstValue: '6.0' },
    ];
    const d = summarizeDay([...SEOUL, ...extra], '20261208', 21);
    assert.equal(d.tmn, -3);
    assert.equal(d.tmx, 6);
    assert.deepEqual(d.now, { hour: 21, temp: 7 });
    assert.equal(d.blocks.length, 1);
  });
  test('대구 내일: 우산 필요, 최대 2mm라 약한 비, 1~2시와 5~23시, 최저 7 최고 8', () => {
    const d = summarizeDay(DAEGU, '20261209', 0);
    assert.equal(d.umbrella, true);
    assert.equal(d.level, 1);
    assert.equal(d.maxPcp, 2);
    assert.deepEqual(d.rainRanges, [{ start: 1, end: 2 }, { start: 5, end: 23 }]);
    assert.equal(d.tmn, 7);
    assert.equal(d.tmx, 8);
  });
  test('내일 시간대 표는 3시간 묶음 8칸이고 묶음 안의 가장 궂은 값을 보인다', () => {
    const d = summarizeDay(DAEGU, '20261209', 0);
    assert.deepEqual(d.blocks.map(b => b.hour), [0, 3, 6, 9, 12, 15, 18, 21]);
    // 0~2시 묶음: 0시는 비 없음, 1~2시는 비 → 비 묶음, 강수확률 60
    assert.equal(d.blocks[0].wet, true);
    assert.equal(d.blocks[0].pop, 60);
    // 12~14시 묶음: 14시 2.0mm 가 최대
    assert.equal(d.blocks[4].pcp, 2);
    assert.equal(d.blocks[0].temp, 10);
  });
  test('오늘 예보가 남지 않았으면 empty', () => {
    const d = summarizeDay(SEOUL, '20261208', 24);
    assert.equal(d.empty, true);
  });
});

describe('합성 표본으로 비의 양과 눈', () => {
  const make = (rows) => rows.flatMap(([hour, pty, pcp, sno = '적설없음']) => [
    ['TMP', '3'], ['SKY', '4'], ['POP', '80'], ['PTY', String(pty)], ['PCP', pcp], ['SNO', sno],
  ].map(([category, fcstValue]) => ({ category, fcstDate: '20261210', fcstTime: `${String(hour).padStart(2, '0')}00`, fcstValue })));

  test('시간당 20mm가 있으면 강한 비 3단계', () => {
    const d = summarizeDay(make([[9, 1, '5.0mm'], [10, 1, '20.0mm'], [11, 0, '강수없음']]), '20261210', 0);
    assert.equal(d.level, 3);
    assert.deepEqual(d.rainRanges, [{ start: 9, end: 10 }]);
  });
  test('50mm 이상이면 매우 강한 비 4단계', () => {
    assert.equal(summarizeDay(make([[9, 1, '50.0mm 이상']]), '20261210', 0).level, 4);
  });
  test('눈(PTY 3)만 오면 kind 는 snow, 비와 섞이면 mix', () => {
    assert.equal(summarizeDay(make([[9, 3, '강수없음', '1.0cm']]), '20261210', 0).kind, 'snow');
    assert.equal(summarizeDay(make([[9, 3, '강수없음'], [10, 1, '1.0mm']]), '20261210', 0).kind, 'mix');
    assert.equal(summarizeDay(make([[9, 2, '1.0mm']]), '20261210', 0).kind, 'mix');
    assert.equal(summarizeDay(make([[9, 4, '5.0mm']]), '20261210', 0).kind, 'rain');
  });
});

describe('두 도시 응답 만들기', () => {
  test('21시 13분 조회면 오늘은 21시부터, 내일은 0시부터 요약한다', () => {
    const out = buildForecast({ seoul: SEOUL, daegu: DAEGU }, kst(2026, 12, 8, 21, 13), { baseDate: '20261208', baseTime: '2000' });
    assert.equal(out.ok, true);
    assert.equal(out.today, '20261208');
    assert.equal(out.tomorrow, '20261209');
    assert.deepEqual(out.base, { date: '20261208', time: '2000' });
    assert.deepEqual(out.cities.map(c => c.name), ['서울', '대구']);
    assert.equal(out.cities[0].days.today.umbrella, false);
    assert.equal(out.cities[0].days.tomorrow.umbrella, true);
    assert.equal(out.cities[1].days.tomorrow.umbrella, true);
    assert.deepEqual(out.cities[1].days.today.now, { hour: 21, temp: 11 });
  });
});
