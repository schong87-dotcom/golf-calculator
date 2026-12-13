// 날씨 화면: /api/weather 요약을 받아 서울과 대구의 우산 판정, 빗방울 그림, 대기질 게이지, 3시간 표를 그린다

const LEVEL_LABEL = ['', '약한 비', '보통 비', '강한 비', '매우 강한 비'];
// 단계별 빗방울 수와 한 번 떨어지는 시간(초). 비가 셀수록 많고 빠르다
const DROPS = [0, 5, 11, 19, 30];
const DURATION = [0, 1.5, 1.15, 0.85, 0.6];
const SKY_LABEL = { 1: '맑음', 3: '구름 많음', 4: '흐림' };
const SKY_ICON = { 1: '☀️', 3: '⛅', 4: '☁️' };
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
// 대기질 게이지 순서와 표시. 등급과 원호 길이는 서버(src/weather/air.js)가 정해 보낸다
const AIR_SHOW = [
  { key: 'pm25', name: '초미세', unit: '㎍/㎥', digits: 0 },
  { key: 'pm10', name: '미세', unit: '㎍/㎥', digits: 0 },
  { key: 'o3', name: '오존', unit: 'ppm', digits: 3 },
];

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let data = null;
let day = 'today';

const dayLabel = (ymd) => {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)));
  return `${d.getUTCDate()}일 (${WEEK[d.getUTCDay()]})`;
};

// 같은 그림이 매번 같게 나오도록 씨앗이 있는 난수
function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

// 우산 덮개 윗면 높이(타원 근사). 덮개 밖이면 바닥까지 떨어진다
const canopyY = (x) => {
  const t = (x - 60) / 48;
  return Math.abs(t) >= 1 ? 116 : 74 - 40 * Math.sqrt(1 - t * t) - 1;
};

function fallingBits(level, kind, seed) {
  const n = DROPS[level];
  const rnd = seeded(seed);
  const dur = DURATION[level] * (kind === 'snow' ? 2.4 : 1);
  const len = 4 + level * 1.6;
  const out = [];
  for (let i = 0; i < n; i++) {
    const x = 8 + (i + rnd()) * (104 / n);
    const y0 = -2 + rnd() * 12;
    const fall = Math.max(8, canopyY(x) - y0 - (kind === 'snow' ? 0 : len));
    const style = `--fall:${fall.toFixed(1)}px;--dur:${(dur * (0.85 + rnd() * 0.3)).toFixed(2)}s;--delay:${(-rnd() * dur).toFixed(2)}s;--p:${(0.25 + rnd() * 0.6).toFixed(2)}`;
    const snowy = kind === 'snow' || (kind === 'mix' && i % 2 === 1);
    out.push(snowy
      ? `<circle class="flake" cx="${x.toFixed(1)}" cy="${y0.toFixed(1)}" r="${(1.8 + rnd() * 1.2).toFixed(1)}" style="${style}"/>`
      : `<line class="drop" x1="${x.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${(x - level * 0.6).toFixed(1)}" y2="${(y0 + len).toFixed(1)}" style="${style}"/>`);
  }
  return out.join('');
}

const UMBRELLA = `
  <path class="canopy" d="M12 74 C12 46 34 34 60 34 C86 34 108 46 108 74 Q96 66 84 74 Q72 66 60 74 Q48 66 36 74 Q24 66 12 74 Z"/>
  <path class="rib" d="M60 34 Q42 48 36 74 M60 34 Q78 48 84 74 M60 34 V74"/>
  <path class="tip" d="M60 34 V27"/>
  <path class="handle" d="M60 74 V102 a6 6 0 0 1 -12 0"/>`;

const SUN = (cx, cy, r) => {
  const rays = Array.from({ length: 8 }, (_, i) => {
    const a = (Math.PI / 4) * i;
    const p = (k) => `${(cx + Math.cos(a) * k).toFixed(1)} ${(cy + Math.sin(a) * k).toFixed(1)}`;
    return `M${p(r + 6)} L${p(r + 13)}`;
  }).join(' ');
  return `<path class="ray" d="${rays}"/><circle class="sun" cx="${cx}" cy="${cy}" r="${r}"/>`;
};
const CLOUD = (cls) => `<g class="${cls}"><circle cx="40" cy="78" r="16"/><circle cx="62" cy="64" r="22"/><circle cx="84" cy="78" r="15"/><rect x="40" y="74" width="44" height="20"/></g>`;

function art(d, seed) {
  if (d.umbrella) {
    return `<svg class="art" viewBox="0 0 120 112" data-umbrella="yes" data-level="${d.level}" aria-hidden="true">${fallingBits(d.level, d.kind, seed)}${UMBRELLA}</svg>`;
  }
  const sky = d.sky === 1 ? SUN(60, 60, 22) : d.sky === 3 ? SUN(78, 46, 17) + CLOUD('cloud light') : CLOUD('cloud');
  return `<svg class="art" viewBox="0 0 120 112" data-umbrella="no" data-level="0" aria-hidden="true">${sky}</svg>`;
}

const amount = (mm) => (mm <= 0 ? '' : mm < 1 ? '1mm 미만' : `최대 ${mm}mm`);
const kindLabel = (d) => (d.kind === 'snow' ? '눈' : d.kind === 'mix' ? '비 또는 눈' : LEVEL_LABEL[d.level]);
const ranges = (rs) => rs.map((r) => (r.start === r.end ? `${r.start}시` : `${r.start}~${r.end}시`)).join(', ');

// 대기질은 지금 측정한 값이라 오늘 탭에만 둔다
function airRow(c) {
  const a = day === 'today' && data.air?.ok ? data.air.cities?.[c.id] : null;
  if (!a) return '';
  const gauge = (item) => {
    const v = a[item.key];
    const value = v ? v.value.toFixed(item.digits) : '-';
    return `<div class="gauge" data-item="${item.key}" data-grade="${v ? v.grade : 0}">
      <div class="ring"><svg viewBox="0 0 48 48" aria-hidden="true"><circle class="track" cx="24" cy="24" r="21"/><circle class="arc" cx="24" cy="24" r="21" pathLength="100" stroke-dasharray="${v ? v.pct : 0} 100"/></svg>
      <p class="val"><b>${esc(value)}</b><small>${item.unit}</small></p></div>
      <p class="name">${item.name}</p><p class="grade">${v ? esc(v.label) : '-'}</p></div>`;
  };
  return `<div class="air" aria-label="대기질">${AIR_SHOW.map(gauge).join('')}</div>`;
}

function cityPanel(c, i) {
  const d = c.days[day];
  if (!d || d.empty) {
    return `<section class="city" data-city="${esc(c.id)}"><h2>${esc(c.name)}</h2>
      <p class="verdict none">오늘 예보 끝</p><p class="detail">내일 탭을 보세요</p>${airRow(c)}</section>`;
  }
  const temps = [];
  if (day === 'today' && d.now?.temp != null) temps.push(`<span class="temp-now">${d.now.hour}시 ${d.now.temp}°</span>`);
  if (d.tmn != null || d.tmx != null) {
    temps.push(`<span class="temp-range">${d.tmn != null ? `최저 <b>${d.tmn}°</b>` : ''} ${d.tmx != null ? `최고 <b>${d.tmx}°</b>` : ''}</span>`);
  }
  const info = d.umbrella
    ? `<p class="rain-kind"><b>${esc(kindLabel(d))}</b> ${esc(d.kind === 'rain' ? amount(d.maxPcp) : '')}</p>
       <p class="rain-when">${esc(ranges(d.rainRanges))}</p>`
    : `<p class="detail">${esc(SKY_LABEL[d.sky] || '')}, 강수확률 ${d.maxPop}%</p>`;
  return `<section class="city ${d.umbrella ? 'wet' : 'dry'}" data-city="${esc(c.id)}">
    <h2>${esc(c.name)}</h2>
    ${art(d, (i + 1) * 7919 + d.level * 104729)}
    <p class="verdict">${d.umbrella ? '우산 챙기세요' : '우산 필요 없음'}</p>
    ${info}
    ${d.umbrella ? `<p class="detail pop">강수확률 ${d.maxPop}%</p>` : ''}
    <p class="temps">${temps.join(' ')}</p>
    ${airRow(c)}
  </section>`;
}

function cell(b) {
  if (!b) return '<td></td>';
  const icon = b.wet ? (b.pty === 3 ? '❄️' : '☔') : (SKY_ICON[b.sky] || '');
  // 칸이 좁아 1mm 미만은 칸 색으로만 알리고 1mm 이상만 숫자로 적는다
  const mm = b.wet && b.pcp >= 1 ? `<small>${b.pcp}mm</small>` : '';
  return `<td class="${b.wet ? 'wet' : ''}"><span class="ic">${icon}</span><b>${b.pop}%</b>${mm}<span class="t">${b.temp ?? ''}°</span></td>`;
}

function table() {
  const days = data.cities.map((c) => c.days[day]);
  const hours = [...new Set(days.flatMap((d) => (d?.blocks || []).map((b) => b.hour)))].sort((a, b) => a - b);
  if (!hours.length) return '';
  const head = data.cities.map((c) => `<th>${esc(c.name)}</th>`).join('');
  const rows = hours.map((h) => `<tr><th>${h}시</th>${days.map((d) => cell(d?.blocks?.find((b) => b.hour === h))).join('')}</tr>`).join('');
  return `<table class="hours"><thead><tr><th>시각</th>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

function render() {
  for (const tab of document.querySelectorAll('[role=tab]')) {
    const on = tab.dataset.day === day;
    tab.setAttribute('aria-selected', String(on));
    tab.textContent = `${tab.dataset.day === 'today' ? '오늘' : '내일'} ${dayLabel(data[tab.dataset.day])}`;
  }
  const body = $('#body');
  body.className = '';
  body.innerHTML = `<div class="cities">${data.cities.map(cityPanel).join('')}</div>${table()}`;
  const t = new Date(new Date(data.generatedAt).getTime() + 9 * 3600 * 1000);
  const hm = `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
  const b = data.base;
  const lines = [`기상청 단기예보, ${+b.date.slice(4, 6)}월 ${+b.date.slice(6, 8)}일 ${+b.time.slice(0, 2)}시 발표, ${hm} 기준`];
  // 에어코리아는 자정을 24:00 으로 적는다
  if (day === 'today' && data.air?.ok) lines.push(`대기질 에어코리아 ${+data.air.dataTime.slice(11, 13) % 24}시 측정, 도시대기 측정소 평균`);
  else if (day === 'today' && data.air) lines.push('대기질 정보를 불러오지 못했습니다');
  $('.source').innerHTML = lines.map(esc).join('<br>');
}

function showError(message) {
  const body = $('#body');
  body.className = 'state error';
  body.innerHTML = `<p><b>날씨를 불러오지 못했습니다</b></p><p class="reason">${esc(message)}</p><button type="button" class="retry">다시 시도</button>`;
  body.querySelector('.retry').addEventListener('click', load);
}

async function load() {
  const body = $('#body');
  body.className = 'state';
  body.textContent = '불러오는 중';
  try {
    const res = await fetch('/api/weather');
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
    data = json;
    // 오늘 예보가 두 도시 모두 끝났으면(밤 11시 이후) 내일을 먼저 보여 준다
    if (data.cities.every((c) => c.days.today?.empty)) day = 'tomorrow';
    render();
  } catch (e) {
    showError(e.message || String(e));
  }
}

for (const tab of document.querySelectorAll('[role=tab]')) {
  tab.addEventListener('click', () => {
    if (!data) return;
    day = tab.dataset.day;
    render();
  });
}

load();
