// 날씨 앱(/weather/) 화면을 검증한다. /api/weather 는 실제 기상청 표본으로 만든 응답이나 합성 응답으로 대신한다.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { mockSupabase, seedSession } from './fake-supabase.mjs';
import { buildForecast } from '../../src/weather/kma.js';

const items = (name) => JSON.parse(readFileSync(new URL(`../fixtures/weather/${name}`, import.meta.url), 'utf8'))
  .response.body.items.item;
// 2026-12-08 21:13 KST 에 20시 발표분을 받은 상황
const REAL = buildForecast(
  { seoul: items('kma-seoul-20261208-2000.json'), daegu: items('kma-daegu-20261208-2000.json') },
  new Date(Date.UTC(2026, 11, 8, 12, 13)),
  { baseDate: '20261208', baseTime: '2000' },
);

// 내일 비의 단계만 바꾼 합성 응답
function withLevels(levels, kind = 'rain') {
  const out = structuredClone(REAL);
  out.cities.forEach((c, i) => {
    Object.assign(c.days.tomorrow, { umbrella: levels[i] > 0, level: levels[i], kind, maxPcp: [0, 1, 5, 20, 40][levels[i]] });
  });
  return out;
}

async function serve(page, body, status = 200) {
  await page.route('**/api/weather', route => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }));
}

const city = (page, id) => page.locator(`section.city[data-city="${id}"]`);

test('앱 모음에서 날씨 카드를 눌러 /weather/ 로 간다', async ({ page }) => {
  await mockSupabase(page);
  await seedSession(page);
  await serve(page, REAL);
  await page.goto('/');
  const link = page.getByRole('link', { name: /날씨/ });
  await expect(link).toHaveAttribute('href', '/weather/');
  await link.click();
  await expect(page).toHaveTitle(/날씨/);
  await expect(city(page, 'seoul')).toBeVisible();
});

test('오늘은 두 도시 모두 우산 필요 없음, 우산 그림 없이 하늘 그림', async ({ page }) => {
  await serve(page, REAL);
  await page.goto('/weather/');
  await expect(page.getByRole('tab', { name: /오늘/ })).toHaveAttribute('aria-selected', 'true');
  for (const id of ['seoul', 'daegu']) {
    await expect(city(page, id).locator('.verdict')).toHaveText('우산 필요 없음');
    await expect(city(page, id).locator('svg.art')).toHaveAttribute('data-umbrella', 'no');
    await expect(city(page, id).locator('.drop')).toHaveCount(0);
  }
  await expect(city(page, 'seoul').locator('h2')).toHaveText('서울');
  await expect(city(page, 'daegu').locator('h2')).toHaveText('대구');
  await expect(city(page, 'daegu').locator('.temp-now')).toContainText('11°');
});

test('내일 탭: 두 도시 모두 우산 챙기세요, 우산과 빗방울, 비 오는 시간', async ({ page }) => {
  await serve(page, REAL);
  await page.goto('/weather/');
  await page.getByRole('tab', { name: /내일/ }).click();
  await expect(page.getByRole('tab', { name: /내일/ })).toHaveAttribute('aria-selected', 'true');
  for (const id of ['seoul', 'daegu']) {
    await expect(city(page, id).locator('.verdict')).toHaveText('우산 챙기세요');
    await expect(city(page, id).locator('svg.art')).toHaveAttribute('data-umbrella', 'yes');
    await expect(city(page, id).locator('.rain-kind')).toContainText('약한 비');
    expect(await city(page, id).locator('.drop').count()).toBeGreaterThan(0);
  }
  await expect(city(page, 'seoul').locator('.rain-when')).toHaveText('8~12시, 19~23시');
  await expect(city(page, 'daegu').locator('.rain-when')).toHaveText('1~2시, 5~23시');
  await expect(city(page, 'seoul').locator('.temp-range')).toContainText('5°');
  await expect(city(page, 'seoul').locator('.temp-range')).toContainText('7°');
});

test('비의 양이 많을수록 우산에 떨어지는 빗방울이 많다 (1 < 2 < 3 < 4단계)', async ({ page }) => {
  const counts = [];
  for (const pair of [[1, 2], [3, 4]]) {
    await page.unroute('**/api/weather');
    await serve(page, withLevels(pair));
    await page.goto('/weather/');
    await page.getByRole('tab', { name: /내일/ }).click();
    for (const id of ['seoul', 'daegu']) {
      await expect(city(page, id).locator('svg.art')).toHaveAttribute('data-level', String(pair[id === 'seoul' ? 0 : 1]));
      counts.push(await city(page, id).locator('.drop').count());
    }
  }
  expect(counts[0]).toBeGreaterThan(0);
  for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeGreaterThan(counts[i - 1]);
  await expect(city(page, 'daegu').locator('.rain-kind')).toContainText('매우 강한 비');
});

test('눈이면 빗방울 대신 눈송이', async ({ page }) => {
  await serve(page, withLevels([1, 1], 'snow'));
  await page.goto('/weather/');
  await page.getByRole('tab', { name: /내일/ }).click();
  await expect(city(page, 'seoul').locator('.flake').first()).toBeVisible();
  await expect(city(page, 'seoul').locator('.drop')).toHaveCount(0);
  await expect(city(page, 'seoul').locator('.rain-kind')).toContainText('눈');
});

test('휴대폰 한 화면(390x844)에 서울과 대구가 나란히, 스크롤 없이 다 들어간다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serve(page, REAL);
  await page.goto('/weather/');
  await page.getByRole('tab', { name: /내일/ }).click(); // 시간대 표가 가장 긴 탭
  const seoul = await city(page, 'seoul').boundingBox();
  const daegu = await city(page, 'daegu').boundingBox();
  const cap = await page.locator('#capture').boundingBox();
  expect(Math.abs(seoul.y - daegu.y)).toBeLessThan(1);           // 같은 줄
  expect(daegu.x - (seoul.x + seoul.width)).toBeLessThan(16);     // 딱 붙어 있음
  expect(cap.y + cap.height).toBeLessThanOrEqual(844);            // 캡처 영역 전체가 한 화면
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(0);
  await expect(page.locator('#capture table.hours tbody tr')).toHaveCount(8);
  // 표 칸 안의 글자가 잘리지 않는다
  const clipped = await page.$$eval('#capture table.hours td', tds => tds.filter(td => td.scrollWidth > td.clientWidth).length);
  expect(clipped).toBe(0);
});

test('최저와 최고 온도는 17px 이상 큰 글씨로 따로 한 줄에, 휴대폰 폭에서 잘리지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // 20시 발표 표본에는 오늘 최저와 최고가 없으므로 넣는다. 서울은 글자가 가장 긴 경우(영하 두 자리)
  const longest = structuredClone(REAL);
  Object.assign(longest.cities[0].days.today, { tmn: -12, tmx: -10 });
  Object.assign(longest.cities[1].days.today, { tmn: 3, tmx: 12 });
  await serve(page, longest);
  await page.goto('/weather/');
  for (const tab of [/오늘/, /내일/]) {
    await page.getByRole('tab', { name: tab }).click();
    for (const id of ['seoul', 'daegu']) {
      const m = await city(page, id).evaluate(sec => {
        const r = sec.querySelector('.temp-range');
        const px = el => parseFloat(getComputedStyle(el).fontSize);
        const now = sec.querySelector('.temp-now');
        const rb = r.getBoundingClientRect();
        const sb = sec.getBoundingClientRect();
        const lineH = parseFloat(getComputedStyle(r).lineHeight) || px(r) * 1.3;
        return {
          size: px(r), detail: px(sec.querySelector('.detail')),
          lines: Math.round(rb.height / lineH),
          sameLineAsNow: now ? Math.abs(now.getBoundingClientRect().top - rb.top) < 1 : false,
          inside: rb.left >= sb.left && rb.right <= sb.right,
          clipped: r.scrollWidth > r.clientWidth,
        };
      });
      expect(m.size).toBeGreaterThanOrEqual(17);
      expect(m.size).toBeGreaterThan(m.detail);
      expect(m.lines).toBe(1);
      expect(m.sameLineAsNow).toBe(false);
      expect(m.inside).toBe(true);
      expect(m.clipped).toBe(false);
    }
  }
  await page.getByRole('tab', { name: /오늘/ }).click();
  await expect(city(page, 'seoul').locator('.temp-range')).toHaveText('최저 -12° 최고 -10°');
});

test('맨 위 제목은 「효신1기 날씨 알리미」이고 「우산 필요할까?」는 없다, 휴대폰 폭에서 한 줄', async ({ page }) => {
  // 탭 글자가 가장 긴 두 자리 날짜까지, 폭이 좁은 휴대폰(375, 360)까지 본다
  for (const width of [390, 375, 360])
  for (const [today, tomorrow] of [['20261208', '20261209'], ['20261220', '20261221'], ['20261228', '20261229'], ['20261230', '20261231']]) {
  await page.setViewportSize({ width, height: 844 });
  await page.unroute('**/api/weather');
  await serve(page, { ...REAL, today, tomorrow });
  await page.goto('/weather/');
  await expect(page.locator('h1')).toHaveText('효신1기 날씨 알리미');
  await expect(page.locator('body')).not.toContainText('우산 필요할까');
  await expect(page.getByRole('tab', { name: /내일/ })).toContainText(`${Number(tomorrow.slice(6))}일`);
  const m = await page.evaluate(() => {
    const h1 = document.querySelector('h1');
    const cap = document.querySelector('#capture').getBoundingClientRect();
    const r = h1.getBoundingClientRect();
    const px = parseFloat(getComputedStyle(h1).fontSize);
    const tabs = [...document.querySelectorAll('.tabs button')].map(b => {
      const t = b.getBoundingClientRect();
      return t.left >= cap.left && t.right <= cap.right && b.scrollWidth <= b.clientWidth;
    });
    return { lines: Math.round(r.height / (px * 1.25)), inside: r.left >= cap.left && r.right <= cap.right, tabs };
  });
  expect(m.lines, `${width} ${today} ${tomorrow}`).toBe(1);
  expect(m.inside).toBe(true);
  expect(m.tabs).toEqual([true, true]);
  }
});

test('카드 맨 위 서울과 대구 글자는 「우산 챙기세요」보다 한 단계(2~4px) 크다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serve(page, REAL);
  await page.goto('/weather/');
  for (const tab of [/오늘/, /내일/]) {
    await page.getByRole('tab', { name: tab }).click();
    for (const id of ['seoul', 'daegu']) {
      const [h2, verdict] = await city(page, id).evaluate(sec => ['h2', '.verdict']
        .map(q => parseFloat(getComputedStyle(sec.querySelector(q)).fontSize)));
      expect(h2 - verdict).toBeGreaterThanOrEqual(2);
      expect(h2 - verdict).toBeLessThanOrEqual(4);
    }
  }
});

test('출처와 발표시각을 밝히고, 가운데점과 줄표를 쓰지 않는다', async ({ page }) => {
  await serve(page, REAL);
  await page.goto('/weather/');
  await expect(page.locator('.source')).toContainText('기상청 단기예보');
  await expect(page.locator('.source')).toContainText('12월 8일 20시 발표');
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(/[·—]/);
});

test('서버가 실패하면 빈 화면 대신 사유를 보여 준다', async ({ page }) => {
  await serve(page, { ok: false, error: '기상청 응답 오류: 등록되지 않은 서비스키' }, 502);
  await page.goto('/weather/');
  await expect(page.locator('.error')).toContainText('날씨를 불러오지 못했습니다');
  await expect(page.locator('.error')).toContainText('등록되지 않은 서비스키');
});
