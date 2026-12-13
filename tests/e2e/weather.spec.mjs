// 날씨 앱(/weather/) 화면을 검증한다. /api/weather 는 실제 기상청 표본으로 만든 응답이나 합성 응답으로 대신한다.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { mockSupabase, seedSession } from './fake-supabase.mjs';
import { buildForecast } from '../../src/weather/kma.js';
import { buildAir } from '../../src/weather/air.js';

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

// 대기질(에어코리아) 합성 값. 서울은 사용자가 보여 준 그림과 같은 값, 대구는 매우나쁨, 나쁨, 보통
const st = (pm25, pm10, o3) => ({ stationName: '가', mangName: '도시대기', dataTime: '2026-12-08 21:00', pm25Value: String(pm25), pm10Value: String(pm10), o3Value: String(o3) });
const AIR = buildAir({ seoul: [st(21, 29, '0.010')], daegu: [st(80, 95, '0.040')] });
const withAir = (body, air = AIR) => ({ ...structuredClone(body), air });
const gauges = (page, id) => city(page, id).locator('.air .gauge');

// 게이지를 넣기 전(커밋 3f681db) 390x844 에서 잰 위치와 크기 [x, y, 너비, 높이]
const BEFORE = {
  h2: { seoul: [31, 138, 153, 28], daegu: [206, 138, 153, 28] },
  art: { seoul: [41.5, 168, 132, 104], daegu: [216.5, 168, 132, 104] },
  verdict: { seoul: [31, 274, 153, 25], daegu: [206, 274, 153, 25] },
  tomorrowTemps: { seoul: [31, 361, 153, 21], daegu: [206, 361, 153, 21] },
  tomorrowCapture: [10, 36, 370, 645],
};
const boxOf = (loc) => loc.evaluate(el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
const expectBox = (got, want, what) => got.forEach((v, i) => expect(Math.abs(v - want[i]), `${what} ${got} vs ${want}`).toBeLessThanOrEqual(0.5));

test('오늘 탭: 서울과 대구 카드마다 초미세, 미세, 오존 원형 게이지가 이 순서로 값, 단위, 등급을 보여 준다', async ({ page }) => {
  await serve(page, withAir(REAL));
  await page.goto('/weather/');
  const want = {
    seoul: { values: ['21', '29', '0.010'], grades: ['보통', '좋음', '좋음'] },
    daegu: { values: ['80', '95', '0.040'], grades: ['매우나쁨', '나쁨', '보통'] },
  };
  for (const id of ['seoul', 'daegu']) {
    await expect(gauges(page, id)).toHaveCount(3);
    expect(await gauges(page, id).evaluateAll(gs => gs.map(g => g.dataset.item))).toEqual(['pm25', 'pm10', 'o3']);
    await expect(gauges(page, id).locator('.name')).toHaveText(['초미세', '미세', '오존']);
    await expect(gauges(page, id).locator('.val b')).toHaveText(want[id].values);
    await expect(gauges(page, id).locator('.val small')).toHaveText(['㎍/㎥', '㎍/㎥', 'ppm']);
    await expect(gauges(page, id).locator('.grade')).toHaveText(want[id].grades);
    await expect(gauges(page, id).locator('svg circle.arc')).toHaveCount(3);
  }
  expect(await page.locator('body').innerText()).not.toMatch(/[·—]/);
});

test('등급마다 원 색이 다르고, 값이 클수록 원호가 길다', async ({ page }) => {
  await serve(page, withAir(REAL));
  await page.goto('/weather/');
  const arc = (id, item) => city(page, id).locator(`.gauge[data-item="${item}"] circle.arc`);
  const color = (loc) => loc.evaluate(el => getComputedStyle(el).stroke);
  const colors = [await color(arc('seoul', 'pm10')), await color(arc('seoul', 'pm25')), await color(arc('daegu', 'pm10')), await color(arc('daegu', 'pm25'))];
  expect(new Set(colors).size, colors.join(' ')).toBe(4); // 좋음, 보통, 나쁨, 매우나쁨
  const len = async (loc) => parseFloat((await loc.getAttribute('stroke-dasharray')).split(' ')[0]);
  expect(await len(arc('daegu', 'pm25'))).toBeGreaterThan(await len(arc('seoul', 'pm25')));
  expect(await len(arc('daegu', 'pm10'))).toBeGreaterThan(await len(arc('seoul', 'pm10')));
  expect(await len(arc('daegu', 'o3'))).toBeGreaterThan(await len(arc('seoul', 'o3')));
});

test('내일 탭에는 게이지가 없다(지금 측정한 값이라서), 오늘 탭으로 돌아오면 다시 보인다', async ({ page }) => {
  await serve(page, withAir(REAL));
  await page.goto('/weather/');
  await page.getByRole('tab', { name: /내일/ }).click();
  await expect(page.locator('.air')).toHaveCount(0);
  await page.getByRole('tab', { name: /오늘/ }).click();
  await expect(page.locator('.air')).toHaveCount(2);
});

test('대기질을 못 불러오면 게이지만 빠지고 날씨는 그대로, 한 도시만 실패하면 그 도시만 빠진다', async ({ page }) => {
  await serve(page, withAir(REAL, { ok: false, error: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR' }));
  await page.goto('/weather/');
  await expect(city(page, 'seoul').locator('.verdict')).toHaveText('우산 필요 없음');
  await expect(page.locator('.air')).toHaveCount(0);
  await expect(page.locator('.source')).toContainText('대기질 정보를 불러오지 못했습니다');

  await page.unroute('**/api/weather');
  const half = structuredClone(AIR);
  half.cities.daegu = null;
  await serve(page, withAir(REAL, half));
  await page.goto('/weather/');
  await expect(gauges(page, 'seoul')).toHaveCount(3);
  await expect(city(page, 'daegu').locator('.air')).toHaveCount(0);
  await expect(city(page, 'daegu').locator('.verdict')).toHaveText('우산 필요 없음');
});

test('게이지를 넣어도 기존 그림 크기와 위치는 그대로다(390x844)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serve(page, withAir(REAL));
  await page.goto('/weather/');
  await expect(page.locator('.air')).toHaveCount(2);
  for (const id of ['seoul', 'daegu']) {
    expectBox(await boxOf(city(page, id).locator('h2')), BEFORE.h2[id], `${id} 도시 이름`);
    expectBox(await boxOf(city(page, id).locator('svg.art')), BEFORE.art[id], `${id} 그림`);
    expectBox(await boxOf(city(page, id).locator('.verdict')), BEFORE.verdict[id], `${id} 판정`);
  }
  await page.getByRole('tab', { name: /내일/ }).click();
  for (const id of ['seoul', 'daegu']) {
    expectBox(await boxOf(city(page, id).locator('svg.art')), BEFORE.art[id], `${id} 내일 그림`);
    expectBox(await boxOf(city(page, id).locator('.temps')), BEFORE.tomorrowTemps[id], `${id} 내일 기온`);
  }
  expectBox(await boxOf(page.locator('#capture')), BEFORE.tomorrowCapture, '내일 캡처 영역');
});

test('휴대폰 폭(390, 375, 360)에서 게이지가 카드 안에 들어가고 글자가 잘리거나 겹치지 않는다, 두 도시 게이지 줄은 같은 높이', async ({ page }) => {
  // 가장 빡빡한 경우: 서울은 비 오는 카드(줄이 많음), 대구는 맑은 카드, 숫자는 네 자리와 오존 0.188
  const body = structuredClone(REAL);
  body.cities[0].days.today = structuredClone(body.cities[0].days.tomorrow);
  Object.assign(body.cities[1].days.today, { tmn: -12, tmx: -10 });
  const wide = buildAir({ seoul: [st(188, 1088, '0.188')], daegu: [st(5, 8, '0.002')] });
  for (const width of [390, 375, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await page.unroute('**/api/weather');
    await serve(page, withAir(body, wide));
    await page.goto('/weather/');
    await expect(page.locator('.air')).toHaveCount(2);
    const m = await page.evaluate(() => {
      const out = { problems: [], airTops: [] };
      for (const sec of document.querySelectorAll('section.city')) {
        const card = sec.getBoundingClientRect();
        out.airTops.push(sec.querySelector('.air').getBoundingClientRect().top);
        const gs = [...sec.querySelectorAll('.gauge')];
        gs.forEach((g, i) => {
          const r = g.getBoundingClientRect();
          if (r.left < card.left - 0.5 || r.right > card.right + 0.5 || r.bottom > card.bottom + 0.5) out.problems.push(`${sec.dataset.city} ${g.dataset.item} 카드 밖`);
          if (i > 0 && gs[i - 1].getBoundingClientRect().right > r.left + 0.5) out.problems.push(`${sec.dataset.city} ${g.dataset.item} 옆과 겹침`);
          const ring = g.querySelector('.ring').getBoundingClientRect();
          if (Math.abs(ring.width - ring.height) > 0.5) out.problems.push(`${g.dataset.item} 원이 찌그러짐`);
          const num = g.querySelector('.val b').getBoundingClientRect();
          if (num.width > ring.width - 8) out.problems.push(`${sec.dataset.city} ${g.dataset.item} 숫자가 원 테두리에 닿음 ${num.width} ${ring.width}`);
          for (const q of ['.val b', '.val small', '.name', '.grade']) {
            const el = g.querySelector(q);
            if (el.scrollWidth > el.clientWidth) out.problems.push(`${sec.dataset.city} ${g.dataset.item} ${q} 잘림`);
            const t = el.getBoundingClientRect();
            if (t.left < r.left - 0.5 || t.right > r.right + 0.5) out.problems.push(`${sec.dataset.city} ${g.dataset.item} ${q} 칸 밖`);
          }
        });
      }
      out.over = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const cap = document.querySelector('#capture').getBoundingClientRect();
      out.capBottom = cap.bottom;
      return out;
    });
    expect(m.problems, `${width}`).toEqual([]);
    expect(m.over, `${width}`).toBeLessThanOrEqual(0);
    expect(Math.abs(m.airTops[0] - m.airTops[1]), `${width} 게이지 줄 높이`).toBeLessThan(1);
    if (width === 390) expect(m.capBottom).toBeLessThanOrEqual(844); // 시간대 표 8줄까지 있어도 캡처 영역 전체가 한 화면
  }
  await expect(gauges(page, 'seoul').locator('.val b')).toHaveText(['188', '1088', '0.188']);
  await expect(gauges(page, 'seoul').locator('.grade')).toHaveText(['매우나쁨', '매우나쁨', '매우나쁨']);
});

test('출처 줄에 대기질은 에어코리아 몇 시 측정인지 밝힌다', async ({ page }) => {
  await serve(page, withAir(REAL));
  await page.goto('/weather/');
  await expect(page.locator('.source')).toContainText('기상청 단기예보');
  await expect(page.locator('.source')).toContainText('대기질 에어코리아 21시 측정');
  await expect(page.locator('.source')).toContainText('측정소 평균');
});
