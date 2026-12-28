import {
  storage,
  uid,
  compressImage,
  makeGarmentIllustration,
  DEFAULT_CATEGORIES,
  SEASONS,
  STYLES,
  PRESET_CITIES,
  STATUSES,
  COLORS
} from './db.js';

const OCCASIONS = ['通勤', '休闲', '约会', '正式', '运动', '旅行'];
const COMFORT_TAGS = ['偏冷', '刚好', '偏热'];
const NEUTRAL_COLORS = new Set(['米白', '纯白', '燕麦', '卡其', '浅灰', '炭黑', '藏青']);
const EARTH_COLORS = new Set(['米白', '燕麦', '卡其', '焦糖', '炭黑']);

const MANUAL_WEATHER_BANDS = [
  { id: 'freezing', label: '寒冬 <8°C', temp: 4, min: 0, max: 8, desc: '寒冷', rainProb: 10 },
  { id: 'chilly', label: '偏冷 8-16°C', temp: 12, min: 8, max: 16, desc: '凉爽偏冷', rainProb: 15 },
  { id: 'mild', label: '舒适 17-23°C', temp: 20, min: 16, max: 24, desc: '舒适宜人', rainProb: 15 },
  { id: 'warm', label: '温暖 24-28°C', temp: 26, min: 22, max: 29, desc: '温暖', rainProb: 20 },
  { id: 'hot', label: '炎热 >28°C', temp: 32, min: 27, max: 35, desc: '炎热', rainProb: 20 }
];

// ---- Global State ----
const state = {
  tab: 'wardrobe', // wardrobe | calendar | outfits | stats
  items: [],
  logsMap: {}, // { 'YYYY-MM-DD': { date, itemIds, photo, note, occasion, comfort } }
  outfits: [],
  categories: [...DEFAULT_CATEGORIES],
  brands: [], // saved historical brands
  location: null, // { name, sub, lat, lon }
  preferredStyle: '全部',
  weather: null, // { temp, feelsLike, min, max, code, desc, rainProb, isRain, fetchedAt, locKey, isManual }
  // Wardrobe filters
  search: '',
  category: '全部',
  season: '全部',
  color: '全部',
  status: 'active', // active | idle | retired | all
  sort: 'wears_desc', // wears_desc | wears_asc | cpw_asc | idle_desc | newest
  filterOpen: false,
  // Calendar state
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(), // 0-indexed
  selectedDate: todayStr(),
  // Stats subtabs
  rankTab: 'most', // most | best_cpw | idle
  statDim: 'category', // category | brand | date | color
  statMetric: 'count', // count | value
  statDateGrain: 'month', // year | month | day
  statScope: 'active' // active | all
};

// ---- Helpers ----
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function diffDays(dateStr) {
  if (!dateStr) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today - dt) / 86400000));
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatMoney(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  const n = Number(v);
  return n >= 100 ? `¥${Math.round(n).toLocaleString()}` : `¥${n.toFixed(1).replace(/\.0$/, '')}`;
}

function getItemPhoto(item) {
  return item.photo || makeGarmentIllustration(item.category, item.colorHex || '#D8CCBA');
}

// Compute derived wear stats for every item from logsMap + initialWears
function computeItemStats() {
  const wearDatesByItem = {};
  for (const [date, log] of Object.entries(state.logsMap)) {
    const uniq = new Set(log.itemIds || []);
    for (const id of uniq) {
      if (!wearDatesByItem[id]) wearDatesByItem[id] = [];
      wearDatesByItem[id].push(date);
    }
  }
  for (const id of Object.keys(wearDatesByItem)) {
    wearDatesByItem[id].sort((a, b) => (a < b ? 1 : -1)); // newest first
  }

  const map = {};
  for (const item of state.items) {
    const dates = wearDatesByItem[item.id] || [];
    const totalWears = (Number(item.initialWears) || 0) + dates.length;
    const price = Number(item.price) || 0;
    const cpw = price > 0 && totalWears > 0 ? price / totalWears : null;
    const lastWornDate = dates[0] || null;
    const refDate = lastWornDate || item.purchaseDate || null;
    const idleDays = refDate ? diffDays(refDate) : null;
    map[item.id] = {
      totalWears,
      logWears: dates.length,
      dates,
      cpw,
      lastWornDate,
      idleDays
    };
  }
  return map;
}

// Gather unique historical brands sorted by frequency in wardrobe, plus persisted meta brands
function getBrandHistory() {
  const counts = new Map();
  for (const b of state.brands || []) {
    const clean = (b || '').trim();
    if (clean && !counts.has(clean)) counts.set(clean, 0);
  }
  for (const it of state.items) {
    const clean = (it.brand || '').trim();
    if (!clean) continue;
    counts.set(clean, (counts.get(clean) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], 'zh-CN'))
    .map(([name, count]) => ({ name, count }));
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove('show'), 2100);
}

// ---- Weather Helpers (Open-Meteo, free & no API key) ----
function decodeWmoCode(code) {
  if (code === 0) return { desc: '晴朗', isRain: false };
  if (code <= 3) return { desc: code === 1 ? '晴间多云' : code === 2 ? '多云' : '阴天', isRain: false };
  if (code === 45 || code === 48) return { desc: '有雾', isRain: false };
  if (code >= 51 && code <= 57) return { desc: '毛毛雨', isRain: true };
  if (code >= 61 && code <= 67) return { desc: code <= 63 ? '小到中雨' : '大雨', isRain: true };
  if (code >= 71 && code <= 77) return { desc: '降雪', isRain: true };
  if (code >= 80 && code <= 82) return { desc: '阵雨', isRain: true };
  if (code >= 85 && code <= 86) return { desc: '阵雪', isRain: true };
  if (code >= 95) return { desc: '雷阵雨', isRain: true };
  return { desc: '多云', isRain: false };
}

async function fetchWeatherForLocation(loc, force = false) {
  if (!loc) return null;
  const locKey = `${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}`;
  if (!force && state.weather && state.weather.locKey === locKey && !state.weather.isManual && Date.now() - state.weather.fetchedAt < 30 * 60 * 1000) {
    return state.weather;
  }
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,apparent_temperature,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('天气获取失败');
  const data = await res.json();
  const cur = data.current || {};
  const daily = data.daily || {};
  const code = Number(cur.weather_code ?? 2);
  const wmo = decodeWmoCode(code);
  const rainProb = Number(daily.precipitation_probability_max?.[0] ?? 0);
  const weather = {
    temp: Math.round(Number(cur.temperature_2m ?? 18)),
    feelsLike: Math.round(Number(cur.apparent_temperature ?? cur.temperature_2m ?? 18)),
    min: Math.round(Number(daily.temperature_2m_min?.[0] ?? cur.temperature_2m ?? 15)),
    max: Math.round(Number(daily.temperature_2m_max?.[0] ?? cur.temperature_2m ?? 22)),
    code,
    desc: wmo.desc,
    rainProb,
    isRain: wmo.isRain || rainProb >= 45,
    fetchedAt: Date.now(),
    locKey,
    isManual: false
  };
  state.weather = weather;
  return weather;
}

async function searchCities(query) {
  const q = query.trim();
  if (!q) return [];
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=zh&format=json`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const data = await res.json();
  return (data.results || []).map((r) => ({
    name: r.name,
    sub: [r.admin1, r.country].filter((x) => x && x !== r.name).join(' · '),
    lat: r.latitude,
    lon: r.longitude
  }));
}

function getWeatherProfile(weather) {
  if (!weather) {
    return {
      band: 'mild',
      temp: 18,
      seasons: ['春', '秋', '冬'],
      needCoat: 'optional',
      allowLayerMid: false,
      wantWarmAcc: false,
      avoidSummerOnly: false,
      avoidWinterHeavy: false,
      avoidLightShoes: false,
      advice: '选择所在地后，将按实时气温与降水为你智能匹配层次'
    };
  }
  const t = weather.feelsLike ?? weather.temp;
  const spread = (weather.max ?? t) - (weather.min ?? t);
  let band, seasons, needCoat, allowLayerMid, wantWarmAcc, avoidSummerOnly, avoidWinterHeavy, baseText;
  if (t < 6) {
    band = 'freezing';
    seasons = ['冬', '秋'];
    needCoat = 'must';
    allowLayerMid = true;
    wantWarmAcc = true;
    avoidSummerOnly = true;
    avoidWinterHeavy = false;
    baseText = `严寒天气（体感 ${t}°C），按三明治叠穿：保暖内搭 + 厚外套 + 保暖下装`;
  } else if (t < 14) {
    band = 'cold';
    seasons = ['冬', '秋'];
    needCoat = 'must';
    allowLayerMid = false;
    wantWarmAcc = t < 10;
    avoidSummerOnly = true;
    avoidWinterHeavy = false;
    baseText = `气温偏冷（体感 ${t}°C），建议针织/卫衣打底 + 必配外套`;
  } else if (t < 20) {
    band = 'cool';
    seasons = ['秋', '春', '冬'];
    needCoat = 'prefer';
    allowLayerMid = false;
    wantWarmAcc = false;
    avoidSummerOnly = false;
    avoidWinterHeavy = false;
    baseText = '微凉舒适，适合长袖/衬衫配薄外套叠穿';
  } else if (t < 26) {
    band = 'mild';
    seasons = ['春', '秋', '夏'];
    needCoat = spread >= 8 ? 'prefer' : 'optional';
    allowLayerMid = false;
    wantWarmAcc = false;
    avoidSummerOnly = false;
    avoidWinterHeavy = true;
    baseText = spread >= 8 ? `舒适但昼夜温差大（${weather.min}°~${weather.max}°），建议备一件薄外套` : '温度宜人，轻薄单穿刚好';
  } else {
    band = 'hot';
    seasons = ['夏', '春'];
    needCoat = 'none';
    allowLayerMid = false;
    wantWarmAcc = false;
    avoidSummerOnly = false;
    avoidWinterHeavy = true;
    baseText = '气温较高，优先轻薄透气单品，无需外套';
  }
  const rainTip = weather.isRain ? `；今日${weather.desc}（降水概率 ${weather.rainProb}%），已避开浅色鞋并记得带伞` : '';
  return {
    band,
    temp: t,
    seasons,
    needCoat,
    allowLayerMid,
    wantWarmAcc,
    avoidSummerOnly,
    avoidWinterHeavy,
    avoidLightShoes: Boolean(weather.isRain),
    advice: baseText + rainTip
  };
}

// ---- Sheet Modal Controller ----
const overlay = document.getElementById('sheet-overlay');
const sheetBody = document.getElementById('sheet-body');

function openSheet(html, bindFn) {
  sheetBody.innerHTML = html;
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
  if (bindFn) bindFn(sheetBody);
}

function closeSheet() {
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
}

overlay.addEventListener('click', (e) => {
  if (e.target === overlay) closeSheet();
});

// ---- Main Render Dispatcher ----
function render() {
  const statsMap = computeItemStats();

  // Header
  const titles = {
    wardrobe: '衣橱',
    calendar: '穿搭日历',
    outfits: '搭配灵感',
    stats: '衣橱统计'
  };
  document.getElementById('header-title').textContent = titles[state.tab];

  const headerActions = document.getElementById('header-actions');
  if (state.tab === 'wardrobe') {
    const activeFiltersCount = [
      state.season !== '全部',
      state.color !== '全部',
      state.status !== 'active',
      state.sort !== 'wears_desc'
    ].filter(Boolean).length;
    headerActions.innerHTML = `
      <button class="icon-btn ${state.filterOpen || activeFiltersCount ? 'active' : ''}" id="btn-toggle-filter" title="筛选与排序">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <path d="M4 6h16M7 12h10M10 18h4"/>
        </svg>
      </button>
    `;
    document.getElementById('btn-toggle-filter').onclick = () => {
      state.filterOpen = !state.filterOpen;
      render();
    };
  } else if (state.tab === 'calendar') {
    headerActions.innerHTML = `
      <button class="text-pill-btn" id="btn-go-today">回到今天</button>
    `;
    document.getElementById('btn-go-today').onclick = () => {
      const now = new Date();
      state.calYear = now.getFullYear();
      state.calMonth = now.getMonth();
      state.selectedDate = todayStr();
      render();
    };
  } else if (state.tab === 'outfits') {
    headerActions.innerHTML = `
      <button class="text-pill-btn primary" id="btn-new-outfit-top">+ 新建搭配</button>
    `;
    document.getElementById('btn-new-outfit-top').onclick = () => openOutfitForm();
  } else {
    headerActions.innerHTML = '';
  }

  // Active View Toggle
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.getElementById(`view-${state.tab}`).classList.add('active');
  document.querySelectorAll('.tab-item').forEach((btn) => {
    const active = btn.dataset.tab === state.tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  if (state.tab === 'wardrobe') renderWardrobe(statsMap);
  else if (state.tab === 'calendar') renderCalendar(statsMap);
  else if (state.tab === 'outfits') renderOutfits(statsMap);
  else if (state.tab === 'stats') renderStats(statsMap);
}

// ==========================================
// TAB 1: WARDROBE
// ==========================================
function renderWardrobe(statsMap) {
  const el = document.getElementById('view-wardrobe');

  const activeItems = state.items.filter((i) => i.status === 'active');
  const totalWearsAll = activeItems.reduce((s, i) => s + statsMap[i.id].totalWears, 0);
  const totalSpent = activeItems.reduce((s, i) => s + (Number(i.price) || 0), 0);
  const avgCpw = totalWearsAll > 0 && totalSpent > 0 ? totalSpent / totalWearsAll : null;

  // Filtered list
  let list = state.items.filter((it) => {
    if (state.status !== 'all' && it.status !== state.status) return false;
    if (state.category !== '全部' && it.category !== state.category) return false;
    if (state.season !== '全部' && !(it.seasons || []).includes(state.season)) return false;
    if (state.color !== '全部' && it.color !== state.color) return false;
    if (state.search.trim()) {
      const q = state.search.trim().toLowerCase();
      const hay = `${it.name} ${it.brand || ''} ${it.category} ${it.color || ''} ${it.note || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  list.sort((a, b) => {
    const sa = statsMap[a.id];
    const sb = statsMap[b.id];
    switch (state.sort) {
      case 'wears_asc':
        return sa.totalWears - sb.totalWears;
      case 'cpw_asc': {
        const ca = sa.cpw ?? Infinity;
        const cb = sb.cpw ?? Infinity;
        return ca - cb;
      }
      case 'idle_desc': {
        const ia = sa.idleDays ?? -1;
        const ib = sb.idleDays ?? -1;
        return ib - ia;
      }
      case 'newest':
        return (b.createdAt || 0) - (a.createdAt || 0);
      default:
        return sb.totalWears - sa.totalWears;
    }
  });

  // Category counts (within selected status)
  const statusPool = state.items.filter((i) => state.status === 'all' || i.status === state.status);
  const catCounts = { 全部: statusPool.length };
  for (const c of state.categories) catCounts[c] = statusPool.filter((i) => i.category === c).length;

  const statusLabelMap = { active: '在穿', idle: '闲置', retired: '断舍离' };

  el.innerHTML = `
    <div class="summary-strip">
      <div class="summary-cell">
        <div class="summary-label">在穿单品</div>
        <div class="summary-value">${activeItems.length}<small>件</small></div>
      </div>
      <div class="summary-cell">
        <div class="summary-label">累计穿着</div>
        <div class="summary-value">${totalWearsAll}<small>次</small></div>
      </div>
      <div class="summary-cell">
        <div class="summary-label">均次成本</div>
        <div class="summary-value">${avgCpw !== null ? formatMoney(avgCpw) : '—'}</div>
      </div>
    </div>

    <div class="search-bar">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
        <circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>
      </svg>
      <input id="wardrobe-search" type="search" placeholder="搜索名称、品牌或备注..." value="${esc(state.search)}" />
    </div>

    <div class="chip-row" id="cat-chips">
      ${['全部', ...state.categories].map((cat) => `
        <button class="chip ${state.category === cat ? 'active' : ''}" data-cat="${esc(cat)}">
          ${esc(cat)}<span class="count">${catCounts[cat] || 0}</span>
        </button>
      `).join('')}
      <button class="chip" id="btn-manage-cats" style="border-style:dashed;color:var(--accent);">+ 管理品类</button>
    </div>

    ${state.filterOpen ? `
      <div class="filter-drawer">
        <div>
          <div class="filter-group-label">排序方式</div>
          <div class="filter-pills">
            ${[
              ['wears_desc', '穿得最多'],
              ['wears_asc', '穿得最少'],
              ['cpw_asc', '单次最回本'],
              ['idle_desc', '最久未穿'],
              ['newest', '最新录入']
            ].map(([k, lbl]) => `
              <button class="mini-pill ${state.sort === k ? 'active' : ''}" data-sort="${k}">${lbl}</button>
            `).join('')}
          </div>
        </div>
        <div>
          <div class="filter-group-label">适用季节</div>
          <div class="filter-pills">
            ${['全部', ...SEASONS].map((s) => `
              <button class="mini-pill ${state.season === s ? 'active' : ''}" data-season="${s}">${s}</button>
            `).join('')}
          </div>
        </div>
        <div>
          <div class="filter-group-label">衣物状态</div>
          <div class="filter-pills">
            ${[['active', '在穿'], ['idle', '闲置'], ['retired', '断舍离'], ['all', '全部']].map(([k, lbl]) => `
              <button class="mini-pill ${state.status === k ? 'active' : ''}" data-status="${k}">${lbl}</button>
            `).join('')}
          </div>
        </div>
        <div>
          <div class="filter-group-label">色系筛选</div>
          <div class="filter-pills">
            <button class="mini-pill ${state.color === '全部' ? 'active' : ''}" data-color="全部">全部</button>
            ${COLORS.map((c) => `
              <button class="mini-pill ${state.color === c.name ? 'active' : ''}" data-color="${c.name}">
                <span class="color-swatch" style="background:${c.hex}"></span>${c.name}
              </button>
            `).join('')}
          </div>
        </div>
      </div>
    ` : ''}

    ${list.length === 0 ? `
      <div class="empty-state">
        <p>当前筛选下还没有单品</p>
        <button class="text-pill-btn primary" id="btn-empty-add">+ 录入第一件衣服</button>
      </div>
    ` : `
      <div class="wardrobe-grid">
        ${list.map((it) => {
          const st = statsMap[it.id];
          const cpwStr = st.cpw !== null ? `${formatMoney(st.cpw)}/次` : (it.price ? `买价 ${formatMoney(it.price)}` : it.category);
          const cpwClass = st.cpw !== null ? (st.cpw <= 50 ? 'cpw-tag' : 'cpw-tag high') : '';
          return `
            <article class="item-card ${it.status === 'retired' ? 'retired' : ''}" data-item-id="${it.id}">
              <div class="item-photo-wrap">
                <img src="${getItemPhoto(it)}" alt="${esc(it.name)}" loading="lazy" />
                ${it.status !== 'active' ? `<span class="status-badge">${statusLabelMap[it.status] || it.status}</span>` : ''}
                <span class="wear-badge ${st.totalWears === 0 ? 'zero' : ''}">${st.totalWears} 次</span>
              </div>
              <div class="item-card-body">
                <div class="item-name">${esc(it.name)}</div>
                <div class="item-meta">
                  <span>${esc(it.brand || it.category)}</span>
                  <span class="${cpwClass}">${cpwStr}</span>
                </div>
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `}
  `;

  // Bind events
  const searchInput = el.querySelector('#wardrobe-search');
  searchInput.addEventListener('input', (e) => {
    state.search = e.target.value;
    renderWardrobe(statsMap);
    const next = document.getElementById('wardrobe-search');
    if (next) {
      next.focus();
      next.setSelectionRange(next.value.length, next.value.length);
    }
  });

  el.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.onclick = () => {
      state.category = btn.dataset.cat;
      render();
    };
  });
  const manageCatsBtn = el.querySelector('#btn-manage-cats');
  if (manageCatsBtn) manageCatsBtn.onclick = () => openCategoryManager();

  el.querySelectorAll('[data-sort]').forEach((btn) => {
    btn.onclick = () => {
      state.sort = btn.dataset.sort;
      render();
    };
  });
  el.querySelectorAll('[data-season]').forEach((btn) => {
    btn.onclick = () => {
      state.season = btn.dataset.season;
      render();
    };
  });
  el.querySelectorAll('[data-status]').forEach((btn) => {
    btn.onclick = () => {
      state.status = btn.dataset.status;
      render();
    };
  });
  el.querySelectorAll('[data-color]').forEach((btn) => {
    btn.onclick = () => {
      state.color = btn.dataset.color;
      render();
    };
  });
  el.querySelectorAll('[data-item-id]').forEach((card) => {
    card.onclick = () => openItemDetail(card.dataset.itemId);
  });
  const emptyAdd = el.querySelector('#btn-empty-add');
  if (emptyAdd) emptyAdd.onclick = () => openItemForm();
}

// ==========================================
// TAB 2: CALENDAR (DAILY OOTD)
// ==========================================
function renderCalendar(statsMap) {
  const el = document.getElementById('view-calendar');
  const year = state.calYear;
  const month = state.calMonth;
  const firstDay = new Date(year, month, 1);
  const startDow = firstDay.getDay(); // 0=Sun
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevDays = new Date(year, month, 0).getDate();
  const today = todayStr();

  const cells = [];
  for (let i = startDow - 1; i >= 0; i--) {
    const d = prevDays - i;
    const pm = month === 0 ? 11 : month - 1;
    const py = month === 0 ? year - 1 : year;
    cells.push({
      date: `${py}-${String(pm + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      day: d,
      other: true
    });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      date: `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      day: d,
      other: false
    });
  }
  while (cells.length % 7 !== 0) {
    const d = cells.length - (startDow + daysInMonth) + 1;
    const nm = month === 11 ? 0 : month + 1;
    const ny = month === 11 ? year + 1 : year;
    cells.push({
      date: `${ny}-${String(nm + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      day: d,
      other: true
    });
  }

  const selLog = state.logsMap[state.selectedDate];
  const itemById = Object.fromEntries(state.items.map((i) => [i.id, i]));
  const wornItems = (selLog?.itemIds || []).map((id) => itemById[id]).filter(Boolean);

  // Count how many days logged this month
  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
  const monthLoggedDays = Object.keys(state.logsMap).filter((d) => d.startsWith(monthPrefix)).length;

  el.innerHTML = `
    <div class="cal-card">
      <div class="cal-header">
        <div>
          <div class="cal-month">${year} · ${String(month + 1).padStart(2, '0')}</div>
          <div class="day-log-sub">本月已记录 ${monthLoggedDays} 天穿搭</div>
        </div>
        <div class="cal-nav">
          <button class="icon-btn" id="cal-prev" aria-label="上个月">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m15 18-6-6 6-6"/></svg>
          </button>
          <button class="icon-btn" id="cal-next" aria-label="下个月">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m9 18 6-6-6-6"/></svg>
          </button>
        </div>
      </div>

      <div class="cal-weekdays">
        <span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span>
      </div>

      <div class="cal-grid">
        ${cells.map((c) => {
          const lg = state.logsMap[c.date];
          const isToday = c.date === today;
          const isSel = c.date === state.selectedDate;
          return `
            <button class="cal-day ${c.other ? 'other-month' : ''} ${isToday ? 'today' : ''} ${isSel ? 'selected' : ''}" data-cal-date="${c.date}">
              <span>${c.day}</span>
              ${lg?.photo
                ? `<img class="cal-thumb" src="${lg.photo}" alt="" />`
                : lg && (lg.itemIds?.length > 0 || lg.note)
                  ? `<span class="cal-dot"></span>`
                  : `<span style="height:5px"></span>`
              }
            </button>
          `;
        }).join('')}
      </div>
    </div>

    <div class="day-log-card">
      <div class="day-log-head">
        <div>
          <div class="day-log-date">${state.selectedDate}${state.selectedDate === today ? ' · 今天' : ''}</div>
          <div class="day-log-sub">${wornItems.length > 0 ? `共穿了 ${wornItems.length} 件单品` : '暂无穿搭记录'}</div>
        </div>
        <button class="text-pill-btn primary" id="btn-edit-day-log">
          ${selLog ? '编辑穿搭' : '+ 记这天穿搭'}
        </button>
      </div>

      ${selLog?.photo ? `<img class="ootd-photo" src="${selLog.photo}" alt="每日穿搭" />` : ''}

      ${wornItems.length > 0 ? `
        <div class="worn-strip">
          ${wornItems.map((it) => `
            <button class="worn-mini" data-worn-id="${it.id}">
              <img src="${getItemPhoto(it)}" alt="${esc(it.name)}" />
              <div class="worn-mini-name">${esc(it.name)}</div>
            </button>
          `).join('')}
        </div>
      ` : `
        <div class="empty-state" style="padding: 20px 10px 8px;">
          <p style="margin:0;">点右上角勾选单品或套用搭配，自动累计穿着次数</p>
        </div>
      `}

      ${selLog?.occasion || selLog?.comfort ? `
        <div class="tag-row">
          ${selLog.occasion ? `<span class="soft-tag accent">场景 · ${esc(selLog.occasion)}</span>` : ''}
          ${selLog.comfort ? `<span class="soft-tag">体感 · ${esc(selLog.comfort)}</span>` : ''}
        </div>
      ` : ''}

      ${selLog?.note ? `<div class="log-note">${esc(selLog.note)}</div>` : ''}
    </div>
  `;

  el.querySelector('#cal-prev').onclick = () => {
    if (state.calMonth === 0) { state.calYear--; state.calMonth = 11; }
    else state.calMonth--;
    render();
  };
  el.querySelector('#cal-next').onclick = () => {
    if (state.calMonth === 11) { state.calYear++; state.calMonth = 0; }
    else state.calMonth++;
    render();
  };
  el.querySelectorAll('[data-cal-date]').forEach((btn) => {
    btn.onclick = () => {
      state.selectedDate = btn.dataset.calDate;
      const [y, m] = state.selectedDate.split('-').map(Number);
      state.calYear = y;
      state.calMonth = m - 1;
      render();
    };
  });
  el.querySelector('#btn-edit-day-log').onclick = () => openLogForm(state.selectedDate);
  el.querySelectorAll('[data-worn-id]').forEach((btn) => {
    btn.onclick = () => openItemDetail(btn.dataset.wornId);
  });
}

// ==========================================
// TAB 3: OUTFITS (LOOKBOOK)
// ==========================================
function renderOutfits() {
  const el = document.getElementById('view-outfits');
  const itemById = Object.fromEntries(state.items.map((i) => [i.id, i]));

  const inspireSub = state.location && state.weather
    ? `${state.location.name} ${state.weather.temp}°C ${state.weather.desc}${state.preferredStyle !== '全部' ? ` · ${state.preferredStyle}` : ''}`
    : '选所在地自动匹配实时天气 + 个人风格搭一套';

  const inspireHtml = `
    <div class="inspire-card">
      <div>
        <div style="font-size:14.5px;font-weight:600;color:var(--ink);">今日穿什么 · 智能搭配</div>
        <div style="font-size:12px;color:var(--ink-2);margin-top:2px;">${esc(inspireSub)}</div>
      </div>
      <button class="text-pill-btn primary" id="btn-open-inspire" style="flex-shrink:0;">帮我搭一套</button>
    </div>
  `;

  if (state.outfits.length === 0) {
    el.innerHTML = `
      ${inspireHtml}
      <div class="empty-state">
        <p>把喜欢的几件衣服存成搭配模板，出门一键整套打卡</p>
        <button class="text-pill-btn primary" id="btn-empty-outfit">+ 新建第一套搭配</button>
      </div>
    `;
    el.querySelector('#btn-open-inspire').onclick = () => openInspireSheet();
    el.querySelector('#btn-empty-outfit').onclick = () => openOutfitForm();
    return;
  }

  el.innerHTML = `
    ${inspireHtml}
    <div class="outfit-list">
      ${state.outfits.map((ofit) => {
        const items = (ofit.itemIds || []).map((id) => itemById[id]).filter(Boolean);
        return `
          <article class="outfit-card">
            <div class="outfit-collage">
              ${items.slice(0, 4).map((it) => `
                <div class="outfit-collage-cell">
                  <img src="${getItemPhoto(it)}" alt="${esc(it.name)}" />
                </div>
              `).join('')}
            </div>
            <div class="outfit-footer">
              <div>
                <div class="outfit-title">${esc(ofit.name)}</div>
                <div class="outfit-meta">${items.length} 件单品${ofit.seasons?.length ? ` · ${ofit.seasons.join('/')}` : ''}${ofit.note ? ` · ${esc(ofit.note)}` : ''}</div>
              </div>
              <div style="display:flex;gap:6px;flex-shrink:0;">
                <button class="text-pill-btn" data-edit-outfit="${ofit.id}">编辑</button>
                <button class="text-pill-btn primary" data-wear-outfit="${ofit.id}">今天穿这套</button>
              </div>
            </div>
          </article>
        `;
      }).join('')}
    </div>
  `;

  el.querySelector('#btn-open-inspire').onclick = () => openInspireSheet();
  el.querySelectorAll('[data-edit-outfit]').forEach((btn) => {
    btn.onclick = () => openOutfitForm(btn.dataset.editOutfit);
  });
  el.querySelectorAll('[data-wear-outfit]').forEach((btn) => {
    btn.onclick = async () => {
      const ofit = state.outfits.find((o) => o.id === btn.dataset.wearOutfit);
      if (!ofit) return;
      const t = todayStr();
      const existing = state.logsMap[t] || { date: t, itemIds: [], note: '', photo: '' };
      const merged = Array.from(new Set([...(existing.itemIds || []), ...(ofit.itemIds || [])]));
      const nextLog = {
        ...existing,
        date: t,
        itemIds: merged,
        note: existing.note || `搭配：${ofit.name}`,
        isDemo: false
      };
      await storage.saveLog(nextLog);
      state.logsMap[t] = nextLog;
      showToast(`已将「${ofit.name}」记入今日穿搭`);
      render();
    };
  });
}

// ==========================================
// TAB 4: STATS & DATA MANAGEMENT
// ==========================================
function renderStats(statsMap) {
  const el = document.getElementById('view-stats');
  const active = state.items.filter((i) => i.status === 'active');
  const totalCount = active.length;
  const totalValue = active.reduce((s, i) => s + (Number(i.price) || 0), 0);
  const totalWears = active.reduce((s, i) => s + statsMap[i.id].totalWears, 0);
  const avgCpw = totalWears > 0 && totalValue > 0 ? totalValue / totalWears : null;
  const zeroWearCount = active.filter((i) => statsMap[i.id].totalWears === 0).length;

  let ranked = [];
  if (state.rankTab === 'most') {
    ranked = [...active].sort((a, b) => statsMap[b.id].totalWears - statsMap[a.id].totalWears).slice(0, 6);
  } else if (state.rankTab === 'best_cpw') {
    ranked = active
      .filter((i) => statsMap[i.id].cpw !== null)
      .sort((a, b) => statsMap[a.id].cpw - statsMap[b.id].cpw)
      .slice(0, 6);
  } else {
    // idle / unworn
    ranked = [...active]
      .sort((a, b) => {
        const wa = statsMap[a.id].totalWears === 0 ? 1 : 0;
        const wb = statsMap[b.id].totalWears === 0 ? 1 : 0;
        if (wa !== wb) return wb - wa;
        return (statsMap[b.id].idleDays ?? 0) - (statsMap[a.id].idleDays ?? 0);
      })
      .slice(0, 6);
  }

  // Multi-dimensional breakdown (category | brand | date[year/month/day] | color)
  const statPool = state.statScope === 'all' ? state.items : active;
  const statPoolCount = statPool.length;
  const statPoolValue = statPool.reduce((s, i) => s + (Number(i.price) || 0), 0);

  function buildDimRows() {
    const groups = new Map();
    const pushItem = (key, label, it, extra = {}) => {
      if (!groups.has(key)) {
        groups.set(key, { key, label, count: 0, value: 0, wears: 0, items: [], ...extra });
      }
      const g = groups.get(key);
      g.count += 1;
      g.value += Number(it.price) || 0;
      g.wears += statsMap[it.id]?.totalWears || 0;
      g.items.push(it);
    };

    for (const it of statPool) {
      if (state.statDim === 'category') {
        const c = it.category || '未分类';
        pushItem(c, c, it);
      } else if (state.statDim === 'brand') {
        const b = (it.brand || '').trim() || '未填品牌';
        pushItem(b, b, it);
      } else if (state.statDim === 'date') {
        const raw = (it.purchaseDate || '').trim();
        let k = '未填日期';
        let lbl = '未填日期';
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
          if (state.statDateGrain === 'year') {
            k = raw.slice(0, 4);
            lbl = `${k} 年`;
          } else if (state.statDateGrain === 'month') {
            k = raw.slice(0, 7);
            lbl = k;
          } else {
            k = raw;
            lbl = raw;
          }
        }
        pushItem(k, lbl, it);
      } else {
        const col = it.color || '未设色系';
        pushItem(col, col, it, { hex: it.colorHex || '#D8CCBA' });
      }
    }

    const rows = Array.from(groups.values());
    if (state.statDim === 'date') {
      // Chronological newest-first, with '未填日期' at the end
      rows.sort((a, b) => {
        if (a.key === '未填日期') return 1;
        if (b.key === '未填日期') return -1;
        return a.key < b.key ? 1 : -1;
      });
    } else if (state.statMetric === 'value') {
      rows.sort((a, b) => (b.value - a.value) || (b.count - a.count));
    } else {
      rows.sort((a, b) => (b.count - a.count) || (b.value - a.value));
    }
    return rows;
  }

  const dimRows = buildDimRows();
  const dimMax = dimRows.reduce((m, r) => Math.max(m, state.statMetric === 'value' ? r.value : r.count), 0);

  const hasDemo = state.items.some((i) => i.isDemo) || state.outfits.some((o) => o.isDemo);

  // Current month summary & wardrobe utilization
  const nowMonth = todayStr().slice(0, 7);
  const monthLogs = Object.values(state.logsMap).filter((lg) => lg.date.startsWith(nowMonth));
  const monthUniqueIds = new Set();
  for (const lg of monthLogs) for (const id of lg.itemIds || []) monthUniqueIds.add(id);
  const activeIdSet = new Set(active.map((i) => i.id));
  const monthActiveWorn = Array.from(monthUniqueIds).filter((id) => activeIdSet.has(id)).length;
  const utilizationPct = totalCount > 0 ? Math.round((monthActiveWorn / totalCount) * 100) : 0;

  el.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">在穿总件数</div>
        <div class="kpi-num">${totalCount}</div>
        <div class="kpi-sub">其中 ${zeroWearCount} 件尚未穿过</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">衣橱总价值</div>
        <div class="kpi-num">${formatMoney(totalValue)}</div>
        <div class="kpi-sub">仅统计在穿单品</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">累计穿着次数</div>
        <div class="kpi-num">${totalWears}</div>
        <div class="kpi-sub">共打卡 ${Object.keys(state.logsMap).length} 天</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">整体单次成本</div>
        <div class="kpi-num">${avgCpw !== null ? formatMoney(avgCpw) : '—'}</div>
        <div class="kpi-sub">越穿越划算</div>
      </div>
    </div>

    <div class="section-card">
      <div class="section-head">
        <h2 class="section-title">本月复盘 · ${nowMonth}</h2>
        <span style="font-size:12px;color:var(--sage);font-weight:500;">利用率 ${utilizationPct}%</span>
      </div>
      <div class="month-pill-grid">
        <div class="month-pill-box">
          <strong>${monthLogs.length}</strong>
          <span>本月打卡(天)</span>
        </div>
        <div class="month-pill-box">
          <strong>${monthActiveWorn}</strong>
          <span>穿过单品(件)</span>
        </div>
        <div class="month-pill-box">
          <strong>${Math.max(0, totalCount - monthActiveWorn)}</strong>
          <span>本月未动(件)</span>
        </div>
      </div>
    </div>

    <div class="section-card">
      <div class="section-head">
        <h2 class="section-title">单品洞察榜</h2>
      </div>
      <div class="seg-tabs">
        <button class="seg-btn ${state.rankTab === 'most' ? 'active' : ''}" data-rank="most">最常穿</button>
        <button class="seg-btn ${state.rankTab === 'best_cpw' ? 'active' : ''}" data-rank="best_cpw">最回本</button>
        <button class="seg-btn ${state.rankTab === 'idle' ? 'active' : ''}" data-rank="idle">压箱底</button>
      </div>
      ${ranked.length === 0 ? `<div class="empty-state" style="padding:18px 0;"><p style="margin:0;">暂无可统计单品</p></div>` : `
        <div class="rank-list">
          ${ranked.map((it, idx) => {
            const st = statsMap[it.id];
            let rightMain = `${st.totalWears} 次`;
            let rightSub = st.cpw !== null ? `${formatMoney(st.cpw)}/次` : it.category;
            if (state.rankTab === 'best_cpw') {
              rightMain = `${formatMoney(st.cpw)}/次`;
              rightSub = `已穿 ${st.totalWears} 次`;
            } else if (state.rankTab === 'idle') {
              rightMain = st.totalWears === 0 ? '从未穿' : `${st.idleDays ?? 0} 天未穿`;
              rightSub = st.lastWornDate ? `上次 ${st.lastWornDate}` : (it.purchaseDate ? `购于 ${it.purchaseDate}` : '未记录日期');
            }
            return `
              <button class="rank-row" data-stat-item="${it.id}">
                <span class="rank-no ${idx < 3 ? 'top' : ''}">${idx + 1}</span>
                <img class="rank-thumb" src="${getItemPhoto(it)}" alt="" />
                <div class="rank-info">
                  <div class="rank-name">${esc(it.name)}</div>
                  <div class="rank-sub">${esc(it.brand || it.category)} · ${it.price ? formatMoney(it.price) : '未记价'}</div>
                </div>
                <div class="rank-metric">
                  <strong>${rightMain}</strong>
                  <span>${rightSub}</span>
                </div>
              </button>
            `;
          }).join('')}
        </div>
      `}
    </div>

    <div class="section-card">
      <div class="section-head">
        <h2 class="section-title">多维统计</h2>
        <div style="display:flex;gap:6px;">
          <button type="button" class="mini-pill ${state.statScope === 'active' ? 'active' : ''}" data-stat-scope="active">在穿</button>
          <button type="button" class="mini-pill ${state.statScope === 'all' ? 'active' : ''}" data-stat-scope="all">全部</button>
        </div>
      </div>

      <div class="seg-tabs">
        <button class="seg-btn ${state.statDim === 'category' ? 'active' : ''}" data-stat-dim="category">品类</button>
        <button class="seg-btn ${state.statDim === 'brand' ? 'active' : ''}" data-stat-dim="brand">品牌</button>
        <button class="seg-btn ${state.statDim === 'date' ? 'active' : ''}" data-stat-dim="date">购入日期</button>
        <button class="seg-btn ${state.statDim === 'color' ? 'active' : ''}" data-stat-dim="color">色系</button>
      </div>

      <div class="stat-toolbar">
        ${state.statDim === 'date' ? `
          <div style="display:flex;gap:5px;">
            <button type="button" class="mini-pill ${state.statDateGrain === 'year' ? 'active' : ''}" data-stat-grain="year">按年</button>
            <button type="button" class="mini-pill ${state.statDateGrain === 'month' ? 'active' : ''}" data-stat-grain="month">按月</button>
            <button type="button" class="mini-pill ${state.statDateGrain === 'day' ? 'active' : ''}" data-stat-grain="day">按日</button>
          </div>
        ` : `<span style="font-size:11.5px;color:var(--ink-3);">共 ${dimRows.length} 项 · ${statPoolCount} 件 · ${formatMoney(statPoolValue)}</span>`}
        <div style="display:flex;gap:5px;">
          <button type="button" class="mini-pill ${state.statMetric === 'count' ? 'active' : ''}" data-stat-metric="count">按件数</button>
          <button type="button" class="mini-pill ${state.statMetric === 'value' ? 'active' : ''}" data-stat-metric="value">按金额</button>
        </div>
      </div>

      ${state.statDim === 'date' ? `
        <div style="font-size:11.5px;color:var(--ink-3);margin:-4px 0 10px;">
          共 ${dimRows.length} 个${state.statDateGrain === 'year' ? '年份' : state.statDateGrain === 'month' ? '月份' : '日期'} · ${statPoolCount} 件 · ${formatMoney(statPoolValue)}（点条目看明细）
        </div>
      ` : ''}

      <div class="bar-list">
        ${dimRows.map((d, idx) => {
          const val = state.statMetric === 'value' ? d.value : d.count;
          const totalRef = state.statMetric === 'value' ? statPoolValue : statPoolCount;
          const sharePct = totalRef > 0 ? Math.round((val / totalRef) * 100) : 0;
          const barPct = dimMax > 0 ? Math.max(val > 0 ? 4 : 0, Math.round((val / dimMax) * 100)) : 0;
          const fillCls = state.statDim === 'brand' || state.statDim === 'color' ? 'accent' : '';
          return `
            <button type="button" class="bar-item clickable" data-drill-idx="${idx}">
              <div class="bar-label-row">
                <span class="bar-label-left">
                  ${state.statDim === 'color' ? `<span class="color-swatch" style="background:${d.hex}"></span>` : ''}
                  <strong>${esc(d.label)}</strong>
                </span>
                <span class="bar-meta-right">
                  ${state.statMetric === 'value'
                    ? `${formatMoney(d.value)} · ${d.count} 件 · ${sharePct}%`
                    : `${d.count} 件${d.value > 0 ? ` · ${formatMoney(d.value)}` : ''} · ${sharePct}%`
                  }
                </span>
              </div>
              <div class="bar-track"><div class="bar-fill ${fillCls}" style="width:${barPct}%"></div></div>
            </button>
          `;
        }).join('') || '<div class="empty-state" style="padding:14px 0;"><p style="margin:0;">暂无可统计单品</p></div>'}
      </div>
    </div>

    <div class="section-card">
      <div class="section-head"><h2 class="section-title">数据备份与管理</h2></div>
      <p style="margin:0 0 12px;font-size:12px;color:var(--ink-3);">所有衣服照片与打卡记录均保存在本机 IndexedDB（已自动压缩，占用极小）。建议定期导出 JSON 备份防丢失。</p>
      <div class="data-actions">
        <button class="outline-btn" id="btn-export-json">导出 JSON 备份</button>
        <label class="outline-btn" style="cursor:pointer;">
          导入恢复
          <input type="file" id="input-import-json" accept="application/json,.json" style="display:none;" />
        </label>
      </div>
      ${hasDemo ? `
        <button class="outline-btn danger" id="btn-clear-demo" style="width:100%;margin-top:8px;">
          一键清空演示数据，开始记录我的衣橱
        </button>
      ` : ''}
      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:12px;padding-top:10px;border-top:1px solid var(--border);font-size:11.5px;color:var(--ink-3);">
        <span>当前版本：v1.6（多维统计 · 品牌记忆 · 分层智能搭配）</span>
        <button type="button" id="btn-force-update" style="color:var(--accent);font-weight:500;">检查更新</button>
      </div>
    </div>
  `;

  el.querySelectorAll('[data-rank]').forEach((btn) => {
    btn.onclick = () => {
      state.rankTab = btn.dataset.rank;
      render();
    };
  });
  el.querySelectorAll('[data-stat-dim]').forEach((btn) => {
    btn.onclick = () => {
      state.statDim = btn.dataset.statDim;
      render();
    };
  });
  el.querySelectorAll('[data-stat-metric]').forEach((btn) => {
    btn.onclick = () => {
      state.statMetric = btn.dataset.statMetric;
      render();
    };
  });
  el.querySelectorAll('[data-stat-grain]').forEach((btn) => {
    btn.onclick = () => {
      state.statDateGrain = btn.dataset.statDateGrain;
      render();
    };
  });
  el.querySelectorAll('[data-stat-scope]').forEach((btn) => {
    btn.onclick = () => {
      state.statScope = btn.dataset.statScope;
      render();
    };
  });
  el.querySelectorAll('[data-drill-idx]').forEach((btn) => {
    btn.onclick = () => {
      const row = dimRows[Number(btn.dataset.drillIdx)];
      if (row) openStatDrillSheet(row, statsMap);
    };
  });
  el.querySelectorAll('[data-stat-item]').forEach((btn) => {
    btn.onclick = () => openItemDetail(btn.dataset.statItem);
  });

  el.querySelector('#btn-export-json').onclick = async () => {
    const json = await storage.exportJSON();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `素衣衣橱备份_${todayStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出备份文件');
  };

  el.querySelector('#input-import-json').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await storage.importJSON(text);
      await reloadAll();
      showToast('备份已恢复');
    } catch (err) {
      showToast(err.message || '导入失败');
    }
  };

  const clearDemoBtn = el.querySelector('#btn-clear-demo');
  if (clearDemoBtn) {
    clearDemoBtn.onclick = async () => {
      await storage.clearDemoData();
      await reloadAll();
      showToast('演示数据已清空');
    };
  }

  const updateBtn = el.querySelector('#btn-force-update');
  if (updateBtn) {
    updateBtn.onclick = async () => {
      showToast('正在检查并刷新最新版本...');
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update().catch(() => {})));
      }
      location.reload();
    };
  }
}

function openStatDrillSheet(row, statsMap) {
  const sorted = [...row.items].sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
  const avgCpw = row.wears > 0 && row.value > 0 ? row.value / row.wears : null;
  openSheet(`
    <div class="sheet-head">
      <h3 class="sheet-title">${esc(row.label)}</h3>
      <button class="text-pill-btn" id="drill-close">关闭</button>
    </div>
    <div class="month-pill-grid" style="margin-bottom:14px;">
      <div class="month-pill-box">
        <strong>${row.count}</strong>
        <span>单品数(件)</span>
      </div>
      <div class="month-pill-box">
        <strong>${formatMoney(row.value)}</strong>
        <span>累计金额</span>
      </div>
      <div class="month-pill-box">
        <strong>${avgCpw !== null ? formatMoney(avgCpw) : `${row.wears}次`}</strong>
        <span>${avgCpw !== null ? '均次成本' : '累计穿着'}</span>
      </div>
    </div>
    <div class="rank-list">
      ${sorted.map((it) => {
        const st = statsMap[it.id] || { totalWears: 0, cpw: null };
        return `
          <button class="rank-row" data-drill-item="${it.id}">
            <img class="rank-thumb" src="${getItemPhoto(it)}" alt="" />
            <div class="rank-info">
              <div class="rank-name">${esc(it.name)}</div>
              <div class="rank-sub">${esc(it.brand || it.category)}${it.purchaseDate ? ` · ${it.purchaseDate}` : ''}</div>
            </div>
            <div class="rank-metric">
              <strong>${it.price ? formatMoney(it.price) : '未记价'}</strong>
              <span>穿 ${st.totalWears} 次</span>
            </div>
          </button>
        `;
      }).join('')}
    </div>
  `, (root) => {
    root.querySelector('#drill-close').onclick = closeSheet;
    root.querySelectorAll('[data-drill-item]').forEach((btn) => {
      btn.onclick = () => openItemDetail(btn.dataset.drillItem);
    });
  });
}

// ==========================================
// SHEETS: QUICK MENU / ITEM DETAIL / ITEM FORM / LOG FORM / OUTFIT FORM
// ==========================================
function openQuickMenu() {
  openSheet(`
    <div class="sheet-head">
      <h3 class="sheet-title">快捷记录</h3>
      <button class="text-pill-btn" id="sheet-close">关闭</button>
    </div>
    <div class="quick-menu">
      <button class="quick-menu-item" id="qm-inspire">
        <div class="quick-menu-icon accent">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
        </div>
        <div>
          <div class="quick-menu-title">今日穿什么 · 天气智能搭配</div>
          <div class="quick-menu-desc">按当地实时天气与你的风格随机搭一套</div>
        </div>
      </button>
      <button class="quick-menu-item" id="qm-log-today">
        <div class="quick-menu-icon accent">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3.2v3.3M16 3.2v3.3M3.5 9.8h17"/></svg>
        </div>
        <div>
          <div class="quick-menu-title">记今天穿了什么</div>
          <div class="quick-menu-desc">勾选单品或一键套用搭配，自动累计次数</div>
        </div>
      </button>
      <button class="quick-menu-item" id="qm-add-item">
        <div class="quick-menu-icon">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5a2 2 0 1 1 2 2c0 1-2 1.8-2 3v1"/><path d="M12 11L3.5 17a1.2 1.2 0 0 0 .7 2.2h15.6a1.2 1.2 0 0 0 .7-2.2L12 11z"/></svg>
        </div>
        <div>
          <div class="quick-menu-title">录入一件新衣服</div>
          <div class="quick-menu-desc">拍照/选相册自动压缩，记录品类、价格与季节</div>
        </div>
      </button>
      <button class="quick-menu-item" id="qm-add-outfit">
        <div class="quick-menu-icon">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3.5" y="4" width="7.2" height="16" rx="2"/><rect x="13.3" y="4" width="7.2" height="7.2" rx="2"/><rect x="13.3" y="13.5" width="7.2" height="6.5" rx="2"/></svg>
        </div>
        <div>
          <div class="quick-menu-title">新建一套搭配</div>
          <div class="quick-menu-desc">预存常穿组合，以后一键整套打卡</div>
        </div>
      </button>
    </div>
  `, (root) => {
    root.querySelector('#sheet-close').onclick = closeSheet;
    root.querySelector('#qm-inspire').onclick = () => openInspireSheet();
    root.querySelector('#qm-log-today').onclick = () => openLogForm(todayStr());
    root.querySelector('#qm-add-item').onclick = () => openItemForm();
    root.querySelector('#qm-add-outfit').onclick = () => openOutfitForm();
  });
}

function openItemDetail(itemId) {
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return;
  const statsMap = computeItemStats();
  const st = statsMap[item.id];
  const statusMap = { active: '在穿', idle: '闲置', retired: '已断舍离' };
  const today = todayStr();
  const wornToday = (state.logsMap[today]?.itemIds || []).includes(item.id);

  async function removeItemFromDate(dateStr) {
    const existing = state.logsMap[dateStr];
    if (!existing) return;
    const nextIds = (existing.itemIds || []).filter((id) => id !== item.id);
    if (nextIds.length === 0 && !existing.photo && !existing.note) {
      await storage.deleteLog(dateStr);
      delete state.logsMap[dateStr];
    } else {
      const nextLog = { ...existing, itemIds: nextIds, isDemo: false };
      await storage.saveLog(nextLog);
      state.logsMap[dateStr] = nextLog;
    }
  }

  openSheet(`
    <div class="sheet-head">
      <h3 class="sheet-title">${esc(item.name)}</h3>
      <button class="text-pill-btn" id="btn-edit-this">编辑</button>
    </div>

    <div class="detail-hero">
      <img src="${getItemPhoto(item)}" alt="${esc(item.name)}" />
    </div>

    <div class="detail-stats">
      <div class="detail-stat-box">
        <strong>${st.totalWears}</strong>
        <span>累计穿着(次)</span>
      </div>
      <div class="detail-stat-box">
        <strong>${st.cpw !== null ? formatMoney(st.cpw) : '—'}</strong>
        <span>单次成本</span>
      </div>
      <div class="detail-stat-box">
        <strong>${st.idleDays !== null ? `${st.idleDays}天` : '—'}</strong>
        <span>${st.lastWornDate ? '距上次穿' : '未穿天数'}</span>
      </div>
    </div>

    <button class="primary-btn ${wornToday ? 'worn-done' : 'accent'}" id="btn-wear-today" style="margin-bottom:14px;">
      ${wornToday ? '✓ 今天已穿 · 点此撤销' : '+1 今天穿了这件'}
    </button>

    ${Number(item.price) > 0 ? (() => {
      const targetCpw = 30;
      const targetWears = Math.max(1, Math.ceil(Number(item.price) / targetCpw));
      const remain = Math.max(0, targetWears - st.totalWears);
      const pct = Math.min(100, Math.round((st.totalWears / targetWears) * 100));
      return `
        <div class="cpw-progress-card">
          <div class="bar-label-row" style="margin-bottom:6px;">
            <span style="font-size:12px;color:var(--ink-2);font-weight:500;">回本进度（目标 ¥${targetCpw}/次）</span>
            <span style="font-size:12px;color:${remain === 0 ? 'var(--sage)' : 'var(--accent)'};font-weight:500;">
              ${remain === 0 ? '已超值回本 ✓' : `再穿 ${remain} 次达成`}
            </span>
          </div>
          <div class="bar-track"><div class="bar-fill ${remain === 0 ? '' : 'accent'}" style="width:${pct}%;${remain === 0 ? 'background:var(--sage);' : ''}"></div></div>
        </div>
      `;
    })() : ''}

    <div class="detail-meta-list">
      <div class="detail-meta-row"><span>品类</span><span>${esc(item.category)}</span></div>
      <div class="detail-meta-row"><span>适用季节</span><span>${(item.seasons || []).join(' / ') || '未设置'}</span></div>
      <div class="detail-meta-row"><span>风格标签</span><span>${(item.styles || []).join(' / ') || '百搭'}</span></div>
      <div class="detail-meta-row"><span>色系</span><span style="display:inline-flex;align-items:center;gap:6px;"><span class="color-swatch" style="background:${item.colorHex || '#D8CCBA'}"></span>${esc(item.color || '未设置')}</span></div>
      <div class="detail-meta-row"><span>品牌</span><span>${esc(item.brand || '—')}</span></div>
      <div class="detail-meta-row"><span>购入价格</span><span>${item.price ? formatMoney(item.price) : '—'}</span></div>
      <div class="detail-meta-row"><span>购入日期</span><span>${esc(item.purchaseDate || '—')}</span></div>
      <div class="detail-meta-row"><span>历史初始次数</span><span>${Number(item.initialWears) || 0} 次（日历记录 ${st.logWears} 次）</span></div>
      <div class="detail-meta-row"><span>当前状态</span><span>${statusMap[item.status] || item.status}</span></div>
      ${item.note ? `<div class="detail-meta-row"><span>备注</span><span>${esc(item.note)}</span></div>` : ''}
    </div>

    ${st.dates.length > 0 ? `
      <div style="margin-bottom:14px;">
        <div class="field-label">最近穿着日期（点 × 可撤销误记）</div>
        <div class="filter-pills">
          ${st.dates.slice(0, 10).map((d) => `
            <span class="mini-pill">${d}<button type="button" class="date-pill-rm" data-rm-date="${d}" title="撤销这天记录">×</button></span>
          `).join('')}
        </div>
      </div>
    ` : ''}

    <div class="data-actions">
      <button class="outline-btn" id="btn-cycle-status">切换为${item.status === 'active' ? '闲置' : item.status === 'idle' ? '断舍离' : '在穿'}</button>
      <button class="outline-btn danger" id="btn-delete-item">删除单品</button>
    </div>
  `, (root) => {
    root.querySelector('#btn-edit-this').onclick = () => openItemForm(item.id);

    root.querySelector('#btn-wear-today').onclick = async () => {
      if (wornToday) {
        await removeItemFromDate(today);
        showToast(`已撤销今天的「${item.name}」记录`);
      } else {
        const existing = state.logsMap[today] || { date: today, itemIds: [], note: '', photo: '' };
        const nextLog = {
          ...existing,
          date: today,
          itemIds: [...(existing.itemIds || []), item.id],
          isDemo: false
        };
        await storage.saveLog(nextLog);
        state.logsMap[today] = nextLog;
        showToast(`已记录今天穿了「${item.name}」（误点可再点撤销）`);
      }
      render();
      openItemDetail(item.id);
    };

    root.querySelectorAll('[data-rm-date]').forEach((btn) => {
      btn.onclick = async () => {
        const d = btn.dataset.rmDate;
        await removeItemFromDate(d);
        showToast(`已撤销 ${d} 的穿着记录`);
        render();
        openItemDetail(item.id);
      };
    });

    root.querySelector('#btn-cycle-status').onclick = async () => {
      const order = ['active', 'idle', 'retired'];
      const nextStatus = order[(order.indexOf(item.status) + 1) % order.length];
      item.status = nextStatus;
      item.isDemo = false;
      await storage.saveItem(item);
      showToast(`已切换为「${statusMap[nextStatus]}」`);
      render();
      openItemDetail(item.id);
    };

    root.querySelector('#btn-delete-item').onclick = async () => {
      if (!confirm(`确定删除「${item.name}」吗？`)) return;
      await storage.deleteItem(item.id);
      state.items = state.items.filter((i) => i.id !== item.id);
      closeSheet();
      showToast('已删除单品');
      render();
    };
  });
}

function openItemForm(editId = null) {
  const existing = editId ? state.items.find((i) => i.id === editId) : null;
  let draftPhoto = existing?.photo || '';
  let selCat = existing?.category || state.categories[0] || '上衣';
  let selSeasons = new Set(existing?.seasons || ['秋', '冬']);
  let selStyles = new Set(existing?.styles || []);
  let selColor = existing?.color || '米白';
  let selColorHex = existing?.colorHex || '#F3EFE6';
  let selStatus = existing?.status || 'active';
  const brandHistory = getBrandHistory();

  openSheet(`
    <div class="sheet-head">
      <h3 class="sheet-title">${existing ? '编辑单品' : '录入新衣服'}</h3>
      <button class="text-pill-btn" id="form-cancel">取消</button>
    </div>
    <form id="item-form" class="form-stack">
      <label class="photo-picker" id="photo-drop">
        ${draftPhoto
          ? `<img src="${draftPhoto}" alt="衣物预览" />`
          : `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="12" cy="12" r="3.2"/><path d="M8.5 5 10 3h4l1.5 2"/></svg>
             <span style="font-size:12.5px;">点此拍照或从相册选图（自动压缩）</span>`
        }
        <input type="file" id="item-photo-input" accept="image/*" />
      </label>

      <div>
        <label class="field-label">单品名称 *</label>
        <input class="field-input" id="f-name" required placeholder="例如：燕麦色羊绒毛衣" value="${esc(existing?.name || '')}" />
      </div>

      <div>
        <label class="field-label">品牌${brandHistory.length ? '（可输入新品牌，或直接点选已录品牌）' : ''}</label>
        <div class="brand-combo">
          <input class="field-input" id="f-brand" autocomplete="off" placeholder="如 COS / 优衣库" value="${esc(existing?.brand || '')}" />
          ${brandHistory.length ? `
            <button type="button" class="brand-drop-btn" id="btn-brand-drop" aria-label="展开历史品牌列表">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg>
            </button>
          ` : ''}
          <div class="brand-dropdown" id="brand-dropdown"></div>
        </div>
        ${brandHistory.length ? `
          <div class="filter-pills" id="f-brand-chips" style="margin-top:7px;">
            ${brandHistory.slice(0, 8).map((b) => `
              <button type="button" class="mini-pill ${existing?.brand === b.name ? 'active' : ''}" data-quick-brand="${esc(b.name)}">${esc(b.name)}</button>
            `).join('')}
          </div>
        ` : ''}
      </div>

      <div>
        <label class="field-label">品类</label>
        <div class="filter-pills" id="f-cats">
          ${state.categories.map((c) => `<button type="button" class="mini-pill ${selCat === c ? 'active' : ''}" data-fcat="${esc(c)}">${esc(c)}</button>`).join('')}
          <button type="button" class="mini-pill" id="btn-inline-add-cat" style="border:1px dashed var(--accent);color:var(--accent);background:transparent;">+ 自定义</button>
        </div>
      </div>

      <div>
        <label class="field-label">适用季节（可多选）</label>
        <div class="filter-pills" id="f-seasons">
          ${SEASONS.map((s) => `<button type="button" class="mini-pill ${selSeasons.has(s) ? 'active' : ''}" data-fseason="${s}">${s}</button>`).join('')}
        </div>
      </div>

      <div>
        <label class="field-label">风格标签（可多选，用于智能搭配）</label>
        <div class="filter-pills" id="f-styles">
          ${STYLES.map((st) => `<button type="button" class="mini-pill ${selStyles.has(st) ? 'active' : ''}" data-fstyle="${st}">${st}</button>`).join('')}
        </div>
      </div>

      <div>
        <label class="field-label">主色调</label>
        <div class="filter-pills" id="f-colors">
          ${COLORS.map((c) => `
            <button type="button" class="mini-pill ${selColor === c.name ? 'active' : ''}" data-fcolor="${c.name}" data-fhex="${c.hex}">
              <span class="color-swatch" style="background:${c.hex}"></span>${c.name}
            </button>
          `).join('')}
        </div>
      </div>

      <div class="field-row-2">
        <div>
          <label class="field-label">购入价格 (¥)</label>
          <input class="field-input" id="f-price" type="number" step="0.01" min="0" placeholder="选填，算单次成本" value="${existing?.price ?? ''}" />
        </div>
        <div>
          <label class="field-label">入库前已穿次数</label>
          <input class="field-input" id="f-init-wears" type="number" min="0" step="1" value="${existing?.initialWears ?? 0}" />
        </div>
      </div>

      <div>
        <label class="field-label">购入日期</label>
        <input class="field-input" id="f-date" type="date" value="${existing?.purchaseDate || todayStr()}" />
      </div>

      <div>
        <label class="field-label">状态</label>
        <div class="filter-pills" id="f-statuses">
          ${STATUSES.map((st) => `<button type="button" class="mini-pill ${selStatus === st.key ? 'active' : ''}" data-fstatus="${st.key}">${st.label}</button>`).join('')}
        </div>
      </div>

      <div>
        <label class="field-label">备注</label>
        <input class="field-input" id="f-note" placeholder="版型、尺码、洗护或穿搭心得..." value="${esc(existing?.note || '')}" />
      </div>

      <button type="submit" class="primary-btn">${existing ? '保存修改' : '收入衣橱'}</button>
    </form>
  `, (root) => {
    root.querySelector('#form-cancel').onclick = closeSheet;

    // Brand combo: dropdown + real-time filter + quick-select chips
    const brandInput = root.querySelector('#f-brand');
    const brandDropdown = root.querySelector('#brand-dropdown');
    const brandDropBtn = root.querySelector('#btn-brand-drop');
    let dropdownOpen = false;

    const syncBrandChips = () => {
      const val = brandInput.value.trim();
      root.querySelectorAll('[data-quick-brand]').forEach((b) => {
        b.classList.toggle('active', b.dataset.quickBrand === val);
      });
    };

    const renderBrandDropdown = (filterText = '') => {
      if (!brandHistory.length) {
        brandDropdown.classList.remove('open');
        return;
      }
      const q = filterText.trim().toLowerCase();
      const matched = q
        ? brandHistory.filter((b) => b.name.toLowerCase().includes(q))
        : brandHistory;
      if (!matched.length) {
        brandDropdown.classList.remove('open');
        dropdownOpen = false;
        return;
      }
      brandDropdown.innerHTML = matched.map((b) => `
        <button type="button" class="brand-option ${brandInput.value.trim() === b.name ? 'active' : ''}" data-pick-brand="${esc(b.name)}">
          <span>${esc(b.name)}</span>
          <small>${b.count > 0 ? `${b.count} 件` : '历史记录'}</small>
        </button>
      `).join('');
      brandDropdown.classList.add('open');
      dropdownOpen = true;
      brandDropdown.querySelectorAll('[data-pick-brand]').forEach((opt) => {
        opt.onmousedown = (ev) => ev.preventDefault();
        opt.onclick = () => {
          brandInput.value = opt.dataset.pickBrand;
          brandDropdown.classList.remove('open');
          dropdownOpen = false;
          syncBrandChips();
        };
      });
    };

    if (brandDropBtn) {
      brandDropBtn.onclick = () => {
        if (dropdownOpen) {
          brandDropdown.classList.remove('open');
          dropdownOpen = false;
        } else {
          renderBrandDropdown('');
        }
      };
    }

    brandInput.addEventListener('focus', () => {
      if (brandHistory.length) renderBrandDropdown(brandInput.value);
    });
    brandInput.addEventListener('input', () => {
      syncBrandChips();
      if (brandHistory.length) renderBrandDropdown(brandInput.value);
    });
    brandInput.addEventListener('blur', () => {
      setTimeout(() => {
        brandDropdown.classList.remove('open');
        dropdownOpen = false;
      }, 160);
    });

    root.querySelectorAll('[data-quick-brand]').forEach((btn) => {
      btn.onclick = () => {
        brandInput.value = btn.dataset.quickBrand;
        brandDropdown.classList.remove('open');
        dropdownOpen = false;
        syncBrandChips();
      };
    });

    root.querySelector('#item-photo-input').onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        draftPhoto = await compressImage(file, 900, 0.78);
        const drop = root.querySelector('#photo-drop');
        const oldImg = drop.querySelector('img');
        if (oldImg) oldImg.src = draftPhoto;
        else {
          drop.innerHTML = `<img src="${draftPhoto}" alt="衣物预览" /><input type="file" id="item-photo-input" accept="image/*" />`;
          drop.querySelector('#item-photo-input').onchange = e.target.onchange;
        }
      } catch (err) {
        showToast('图片处理失败，请重试');
      }
    };

    const bindCatPills = () => {
      root.querySelectorAll('[data-fcat]').forEach((btn) => {
        btn.onclick = () => {
          selCat = btn.dataset.fcat;
          root.querySelectorAll('[data-fcat]').forEach((b) => b.classList.toggle('active', b === btn));
        };
      });
    };
    bindCatPills();

    const bindInlineAdd = () => {
      const addBtn = root.querySelector('#btn-inline-add-cat');
      if (!addBtn) return;
      addBtn.onclick = async () => {
        const raw = prompt('输入新的品类名称（如：卫衣、运动服、帽子）');
        const name = (raw || '').trim();
        if (!name) return;
        if (name === '全部') { showToast('不能使用「全部」作为品类名'); return; }
        if (!state.categories.includes(name)) {
          state.categories.push(name);
          await storage.saveCategories(state.categories);
        }
        selCat = name;
        const box = root.querySelector('#f-cats');
        box.innerHTML = `${state.categories.map((c) => `<button type="button" class="mini-pill ${selCat === c ? 'active' : ''}" data-fcat="${esc(c)}">${esc(c)}</button>`).join('')}
          <button type="button" class="mini-pill" id="btn-inline-add-cat" style="border:1px dashed var(--accent);color:var(--accent);background:transparent;">+ 自定义</button>`;
        bindCatPills();
        bindInlineAdd();
        showToast(`已新增并选中品类「${name}」`);
      };
    };
    bindInlineAdd();
    root.querySelectorAll('[data-fseason]').forEach((btn) => {
      btn.onclick = () => {
        const s = btn.dataset.fseason;
        if (selSeasons.has(s)) selSeasons.delete(s);
        else selSeasons.add(s);
        btn.classList.toggle('active', selSeasons.has(s));
      };
    });
    root.querySelectorAll('[data-fstyle]').forEach((btn) => {
      btn.onclick = () => {
        const st = btn.dataset.fstyle;
        if (selStyles.has(st)) selStyles.delete(st);
        else selStyles.add(st);
        btn.classList.toggle('active', selStyles.has(st));
      };
    });
    root.querySelectorAll('[data-fcolor]').forEach((btn) => {
      btn.onclick = () => {
        selColor = btn.dataset.fcolor;
        selColorHex = btn.dataset.fhex;
        root.querySelectorAll('[data-fcolor]').forEach((b) => b.classList.toggle('active', b === btn));
      };
    });
    root.querySelectorAll('[data-fstatus]').forEach((btn) => {
      btn.onclick = () => {
        selStatus = btn.dataset.fstatus;
        root.querySelectorAll('[data-fstatus]').forEach((b) => b.classList.toggle('active', b === btn));
      };
    });

    root.querySelector('#item-form').onsubmit = async (e) => {
      e.preventDefault();
      const name = root.querySelector('#f-name').value.trim();
      if (!name) return;
      const brand = root.querySelector('#f-brand').value.trim();
      const item = {
        id: existing?.id || uid('item'),
        name,
        category: selCat,
        seasons: Array.from(selSeasons),
        styles: Array.from(selStyles),
        color: selColor,
        colorHex: selColorHex,
        brand,
        price: root.querySelector('#f-price').value ? Number(root.querySelector('#f-price').value) : 0,
        purchaseDate: root.querySelector('#f-date').value || '',
        initialWears: Math.max(0, parseInt(root.querySelector('#f-init-wears').value || '0', 10)),
        status: selStatus,
        note: root.querySelector('#f-note').value.trim(),
        photo: draftPhoto,
        isDemo: false,
        createdAt: existing?.createdAt || Date.now()
      };
      await storage.saveItem(item);
      if (brand && !state.brands.includes(brand)) {
        state.brands.push(brand);
        await storage.saveBrands(state.brands);
      }
      if (existing) {
        const idx = state.items.findIndex((i) => i.id === existing.id);
        state.items[idx] = item;
      } else {
        state.items.unshift(item);
      }
      closeSheet();
      showToast(existing ? '已保存修改' : '已收入衣橱');
      render();
    };
  });
}

function openLogForm(dateStr) {
  const existing = state.logsMap[dateStr];
  const selectedIds = new Set(existing?.itemIds || []);
  let draftPhoto = existing?.photo || '';
  let selOccasion = existing?.occasion || '';
  let selComfort = existing?.comfort || '';
  let pickCat = '全部';

  const activeItems = state.items.filter((i) => i.status !== 'retired');

  function renderPicker(root) {
    const filtered = activeItems.filter((i) => pickCat === '全部' || i.category === pickCat);
    const grid = root.querySelector('#log-pick-grid');
    grid.innerHTML = filtered.map((it) => {
      const sel = selectedIds.has(it.id);
      return `
        <button type="button" class="pick-card ${sel ? 'selected' : ''}" data-pick-id="${it.id}">
          <img src="${getItemPhoto(it)}" alt="" />
          <span class="pick-check">${sel ? '✓' : ''}</span>
          <div class="pick-card-name">${esc(it.name)}</div>
        </button>
      `;
    }).join('') || '<div style="grid-column:1/-1;text-align:center;color:var(--ink-3);padding:16px;">该分类暂无单品</div>';

    root.querySelector('#pick-count-lbl').textContent = `已选 ${selectedIds.size} 件`;
    grid.querySelectorAll('[data-pick-id]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.pickId;
        if (selectedIds.has(id)) selectedIds.delete(id);
        else selectedIds.add(id);
        renderPicker(root);
      };
    });
  }

  openSheet(`
    <div class="sheet-head">
      <h3 class="sheet-title">${dateStr} 穿搭</h3>
      <button class="text-pill-btn" id="log-cancel">取消</button>
    </div>

    <div class="form-stack">
      ${state.outfits.length > 0 ? `
        <div>
          <div class="field-label">一键套用搭配</div>
          <div class="chip-row" style="margin-bottom:0;">
            ${state.outfits.map((o) => `<button type="button" class="mini-pill" data-apply-outfit="${o.id}">${esc(o.name)}</button>`).join('')}
          </div>
        </div>
      ` : ''}

      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <span class="field-label" style="margin:0;">选择今天穿的单品</span>
          <span id="pick-count-lbl" style="font-size:12px;color:var(--accent);font-weight:500;">已选 ${selectedIds.size} 件</span>
        </div>
        <div class="chip-row" style="margin-bottom:8px;">
          ${['全部', ...state.categories].map((c) => `<button type="button" class="mini-pill ${pickCat === c ? 'active' : ''}" data-pcat="${esc(c)}">${esc(c)}</button>`).join('')}
        </div>
        <div class="pick-grid" id="log-pick-grid"></div>
      </div>

      <div>
        <label class="field-label">当日 OOTD 全身照（选填）</label>
        <label class="photo-picker" id="ootd-drop" style="aspect-ratio:16/8;">
          ${draftPhoto
            ? `<img src="${draftPhoto}" alt="OOTD" />`
            : `<span style="font-size:12.5px;">+ 上传一张今日穿搭照（自动压缩）</span>`
          }
          <input type="file" id="ootd-photo-input" accept="image/*" />
        </label>
      </div>

      <div>
        <label class="field-label">场景（选填）</label>
        <div class="filter-pills">
          ${OCCASIONS.map((oc) => `<button type="button" class="mini-pill ${selOccasion === oc ? 'active' : ''}" data-occ="${oc}">${oc}</button>`).join('')}
        </div>
      </div>

      <div>
        <label class="field-label">穿衣体感（选填）</label>
        <div class="filter-pills">
          ${COMFORT_TAGS.map((cf) => `<button type="button" class="mini-pill ${selComfort === cf ? 'active' : ''}" data-comf="${cf}">${cf}</button>`).join('')}
        </div>
      </div>

      <div>
        <label class="field-label">天气 / 穿搭笔记（选填）</label>
        <input class="field-input" id="log-note-input" placeholder="例如：12°C 阴天，羊毛大衣刚好..." value="${esc(existing?.note || '')}" />
      </div>

      <button type="button" class="primary-btn" id="btn-save-log">保存今日穿搭</button>
      ${existing ? `<button type="button" class="outline-btn danger" id="btn-del-log">清空这天记录</button>` : ''}
    </div>
  `, (root) => {
    renderPicker(root);
    root.querySelector('#log-cancel').onclick = closeSheet;

    root.querySelectorAll('[data-pcat]').forEach((btn) => {
      btn.onclick = () => {
        pickCat = btn.dataset.pcat;
        root.querySelectorAll('[data-pcat]').forEach((b) => b.classList.toggle('active', b === btn));
        renderPicker(root);
      };
    });

    root.querySelectorAll('[data-apply-outfit]').forEach((btn) => {
      btn.onclick = () => {
        const o = state.outfits.find((x) => x.id === btn.dataset.applyOutfit);
        if (!o) return;
        for (const id of o.itemIds || []) selectedIds.add(id);
        renderPicker(root);
        showToast(`已勾选「${o.name}」的 ${o.itemIds.length} 件单品`);
      };
    });

    const bindPhoto = (inputEl) => {
      inputEl.onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          draftPhoto = await compressImage(file, 960, 0.78);
          const drop = root.querySelector('#ootd-drop');
          drop.innerHTML = `<img src="${draftPhoto}" alt="OOTD" /><input type="file" id="ootd-photo-input" accept="image/*" />`;
          bindPhoto(drop.querySelector('#ootd-photo-input'));
        } catch {
          showToast('照片处理失败');
        }
      };
    };
    bindPhoto(root.querySelector('#ootd-photo-input'));

    root.querySelectorAll('[data-occ]').forEach((btn) => {
      btn.onclick = () => {
        selOccasion = selOccasion === btn.dataset.occ ? '' : btn.dataset.occ;
        root.querySelectorAll('[data-occ]').forEach((b) => b.classList.toggle('active', b.dataset.occ === selOccasion));
      };
    });
    root.querySelectorAll('[data-comf]').forEach((btn) => {
      btn.onclick = () => {
        selComfort = selComfort === btn.dataset.comf ? '' : btn.dataset.comf;
        root.querySelectorAll('[data-comf]').forEach((b) => b.classList.toggle('active', b.dataset.comf === selComfort));
      };
    });

    root.querySelector('#btn-save-log').onclick = async () => {
      const note = root.querySelector('#log-note-input').value.trim();
      if (selectedIds.size === 0 && !draftPhoto && !note) {
        showToast('请至少选择一件衣服或上传照片');
        return;
      }
      const log = {
        date: dateStr,
        itemIds: Array.from(selectedIds),
        photo: draftPhoto,
        occasion: selOccasion,
        comfort: selComfort,
        note,
        isDemo: false
      };
      await storage.saveLog(log);
      state.logsMap[dateStr] = log;
      state.selectedDate = dateStr;
      closeSheet();
      showToast('穿搭已记录，穿着次数已自动更新');
      render();
    };

    const delBtn = root.querySelector('#btn-del-log');
    if (delBtn) {
      delBtn.onclick = async () => {
        await storage.deleteLog(dateStr);
        delete state.logsMap[dateStr];
        closeSheet();
        showToast('已清空该日穿搭记录');
        render();
      };
    }
  });
}

function openOutfitForm(editId = null) {
  const existing = editId ? state.outfits.find((o) => o.id === editId) : null;
  const selectedIds = new Set(existing?.itemIds || []);
  const selSeasons = new Set(existing?.seasons || ['秋', '冬']);
  let pickCat = '全部';
  const activeItems = state.items.filter((i) => i.status !== 'retired');

  function renderPicker(root) {
    const filtered = activeItems.filter((i) => pickCat === '全部' || i.category === pickCat);
    const grid = root.querySelector('#outfit-pick-grid');
    grid.innerHTML = filtered.map((it) => {
      const sel = selectedIds.has(it.id);
      return `
        <button type="button" class="pick-card ${sel ? 'selected' : ''}" data-opick-id="${it.id}">
          <img src="${getItemPhoto(it)}" alt="" />
          <span class="pick-check">${sel ? '✓' : ''}</span>
          <div class="pick-card-name">${esc(it.name)}</div>
        </button>
      `;
    }).join('');
    root.querySelector('#opick-count').textContent = `已选 ${selectedIds.size} 件`;
    grid.querySelectorAll('[data-opick-id]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.opickId;
        if (selectedIds.has(id)) selectedIds.delete(id);
        else selectedIds.add(id);
        renderPicker(root);
      };
    });
  }

  openSheet(`
    <div class="sheet-head">
      <h3 class="sheet-title">${existing ? '编辑搭配' : '新建搭配模板'}</h3>
      <button class="text-pill-btn" id="of-cancel">取消</button>
    </div>
    <div class="form-stack">
      <div>
        <label class="field-label">搭配名称 *</label>
        <input class="field-input" id="of-name" placeholder="例如：冬日焦糖通勤装" value="${esc(existing?.name || '')}" />
      </div>
      <div>
        <label class="field-label">适用季节</label>
        <div class="filter-pills">
          ${SEASONS.map((s) => `<button type="button" class="mini-pill ${selSeasons.has(s) ? 'active' : ''}" data-ofseason="${s}">${s}</button>`).join('')}
        </div>
      </div>
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <span class="field-label" style="margin:0;">挑选单品</span>
          <span id="opick-count" style="font-size:12px;color:var(--accent);font-weight:500;">已选 ${selectedIds.size} 件</span>
        </div>
        <div class="chip-row" style="margin-bottom:8px;">
          ${['全部', ...state.categories].map((c) => `<button type="button" class="mini-pill ${pickCat === c ? 'active' : ''}" data-ofcat="${esc(c)}">${esc(c)}</button>`).join('')}
        </div>
        <div class="pick-grid" id="outfit-pick-grid"></div>
      </div>
      <div>
        <label class="field-label">备注（选填）</label>
        <input class="field-input" id="of-note" placeholder="适合什么场合或气温..." value="${esc(existing?.note || '')}" />
      </div>
      <button type="button" class="primary-btn" id="btn-save-outfit">保存搭配</button>
      ${existing ? `<button type="button" class="outline-btn danger" id="btn-del-outfit">删除搭配</button>` : ''}
    </div>
  `, (root) => {
    renderPicker(root);
    root.querySelector('#of-cancel').onclick = closeSheet;
    root.querySelectorAll('[data-ofseason]').forEach((btn) => {
      btn.onclick = () => {
        const s = btn.dataset.ofseason;
        if (selSeasons.has(s)) selSeasons.delete(s);
        else selSeasons.add(s);
        btn.classList.toggle('active', selSeasons.has(s));
      };
    });
    root.querySelectorAll('[data-ofcat]').forEach((btn) => {
      btn.onclick = () => {
        pickCat = btn.dataset.ofcat;
        root.querySelectorAll('[data-ofcat]').forEach((b) => b.classList.toggle('active', b === btn));
        renderPicker(root);
      };
    });
    root.querySelector('#btn-save-outfit').onclick = async () => {
      const name = root.querySelector('#of-name').value.trim();
      if (!name) { showToast('请填写搭配名称'); return; }
      if (selectedIds.size === 0) { showToast('请至少选择一件衣服'); return; }
      const outfit = {
        id: existing?.id || uid('outfit'),
        name,
        seasons: Array.from(selSeasons),
        itemIds: Array.from(selectedIds),
        note: root.querySelector('#of-note').value.trim(),
        isDemo: false,
        createdAt: existing?.createdAt || Date.now()
      };
      await storage.saveOutfit(outfit);
      if (existing) {
        const idx = state.outfits.findIndex((o) => o.id === existing.id);
        state.outfits[idx] = outfit;
      } else {
        state.outfits.unshift(outfit);
      }
      closeSheet();
      showToast('搭配已保存');
      render();
    };
    const delBtn = root.querySelector('#btn-del-outfit');
    if (delBtn) {
      delBtn.onclick = async () => {
        await storage.deleteOutfit(existing.id);
        state.outfits = state.outfits.filter((o) => o.id !== existing.id);
        closeSheet();
        showToast('搭配已删除');
        render();
      };
    }
  });
}

// Classify any item (including custom categories) into standard outfit slots
function classifySlot(item) {
  const cat = (item.category || '').trim();
  const name = (item.name || '').trim();
  // 1. Exact built-in categories take highest priority (prevents e.g. '毛呢西裤' under 下装 being misread as coat)
  if (cat === '外套') return 'coat';
  if (cat === '连衣裙') return 'dress';
  if (cat === '下装') return 'bottom';
  if (cat === '鞋履') return 'shoe';
  if (cat === '包袋') return 'bag';
  if (cat === '配饰') return 'accessory';
  if (cat === '上衣') return 'top';

  // 2. Semantic matching on custom category name first, then item name
  const matchText = (txt) => {
    if (!txt) return null;
    if (/鞋|靴|乐福|高跟|单鞋|帆布|凉鞋|拖鞋|玛丽珍|穆勒|德训|老爹/.test(txt)) return 'shoe';
    if (/包|托特|斜挎|手提|双肩|腋下|水桶|邮差/.test(txt)) return 'bag';
    if (/围巾|披肩|帽|手套|丝巾|耳饰|耳环|项链|戒指|手链|腰带|皮带|眼镜|墨镜|配饰|袜/.test(txt)) return 'accessory';
    if (/连衣裙|吊带裙|长裙|茶歇裙|针织裙|衬衫裙/.test(txt) && !/半身裙|半裙|短裙/.test(txt)) return 'dress';
    if (/下装|裤|半身裙|半裙|短裙|裙裤|百褶裙|伞裙|A字裙/.test(txt)) return 'bottom';
    if (/外套|大衣|羽绒|棉服|棉袄|风衣|夹克|冲锋衣|西装|西服|开衫|皮衣|羊羔毛|派克|马甲|坎肩|防晒衣|棒球服|牛仔衣|皮草/.test(txt)) return 'coat';
    if (/上衣|毛衣|针织|卫衣|衬衫|衬衣|T恤|t恤|短袖|长袖|打底|背心|吊带|Polo|polo|羊绒|高领|套头/.test(txt)) return 'top';
    return null;
  };
  return matchText(cat) || matchText(name) || 'top';
}

const WARM_KEYWORDS = /羽绒|棉服|棉袄|大衣|双面呢|羊绒|羊毛|加绒|加厚|保暖|毛衣|高领|羊羔毛|派克|皮草|雪地靴|马丁靴|短靴|长靴|围巾|毛线帽|手套|厚/;
const SUMMER_KEYWORDS = /短袖|T恤|t恤|吊带|背心|无袖|短裤|热裤|凉鞋|拖鞋|防晒|真丝|雪纺|薄款|超薄|亚麻/;
const BASE_LAYER_KEYWORDS = /打底|衬衫|衬衣|T恤|t恤|秋衣|长袖|高领打底|保暖内衣/;
const MID_LAYER_KEYWORDS = /毛衣|针织|羊绒|卫衣|开衫|马甲|坎肩|抓绒/;
const WARM_ACC_KEYWORDS = /围巾|披肩|毛线帽|针织帽|帽子|手套|耳罩/;

function openInspireSheet() {
  const statsMap = computeItemStats();
  let selStyle = state.preferredStyle || '全部';
  let preferUnderworn = true;
  let cityPickerOpen = !state.location;
  let weatherLoading = false;
  let weatherError = '';
  let picked = []; // [{ slotKey, roleLabel, item }]
  let missingRoles = []; // e.g. ['厚外套', '保暖下装']

  function isSummerOnly(it) {
    const s = it.seasons || [];
    const onlySummerTag = s.length > 0 && s.every((x) => x === '夏');
    const nameSummer = SUMMER_KEYWORDS.test(`${it.category || ''} ${it.name || ''}`);
    return onlySummerTag || (nameSummer && !s.includes('冬'));
  }

  function isWinterHeavy(it) {
    const s = it.seasons || [];
    const onlyWinterTag = s.length > 0 && s.every((x) => x === '冬');
    const nameHeavy = /羽绒|棉服|棉袄|大衣|双面呢|羊羔毛|派克|皮草|加绒|加厚|雪地靴|围巾/.test(`${it.category || ''} ${it.name || ''}`);
    return onlyWinterTag || nameHeavy;
  }

  function filterByClimate(pool, profile) {
    if (!pool.length) return pool;
    if (profile.avoidSummerOnly) {
      const suitable = pool.filter((it) => !isSummerOnly(it));
      if (suitable.length > 0) return suitable;
      // In freezing/cold weather, do NOT recommend a pure summer camisole/shorts as a fake winter outfit
      return [];
    }
    if (profile.avoidWinterHeavy) {
      const suitable = pool.filter((it) => !isWinterHeavy(it));
      if (suitable.length > 0) return suitable;
      return [];
    }
    return pool;
  }

  function scoreCandidate(it, existingItems, profile) {
    let w = 1.0;
    const text = `${it.category || ''} ${it.name || ''} ${it.note || ''}`;

    // 1. Style preference
    if (selStyle !== '全部') {
      const sts = it.styles || [];
      if (sts.includes(selStyle)) w *= 4.0;
      else if (sts.length === 0) w *= 1.1;
      else w *= 0.35;
    }

    // 2. Weather season + warmth material fit
    const itemSeasons = it.seasons || [];
    if (itemSeasons.length > 0 && profile.seasons.length > 0) {
      const exactPrimary = itemSeasons.includes(profile.seasons[0]);
      const matchAny = profile.seasons.some((s) => itemSeasons.includes(s));
      if (exactPrimary) w *= 3.2;
      else if (matchAny) w *= 1.8;
      else w *= 0.12;
    }
    if (profile.band === 'freezing' || profile.band === 'cold') {
      if (WARM_KEYWORDS.test(text)) w *= profile.band === 'freezing' ? 3.5 : 2.2;
      if (SUMMER_KEYWORDS.test(text)) w *= 0.08;
    } else if (profile.band === 'hot') {
      if (SUMMER_KEYWORDS.test(text)) w *= 2.4;
      if (WARM_KEYWORDS.test(text)) w *= 0.1;
    }

    // 3. Rainy day: avoid pure white / cream shoes
    if (profile.avoidLightShoes && classifySlot(it) === 'shoe' && (it.color === '纯白' || it.color === '米白')) {
      w *= 0.2;
    }

    // 4. Color harmony with already picked items
    const existingColors = existingItems.map((x) => x.color).filter(Boolean);
    const nonNeutrals = existingColors.filter((c) => !NEUTRAL_COLORS.has(c));
    if (it.color) {
      if (NEUTRAL_COLORS.has(it.color)) {
        w *= 1.35;
      } else if (existingColors.every((c) => EARTH_COLORS.has(c)) && EARTH_COLORS.has(it.color)) {
        w *= 1.5;
      } else if (nonNeutrals.length >= 1 && !nonNeutrals.includes(it.color)) {
        w *= 0.4;
      }
    }

    // 5. Rediscover underworn items
    if (preferUnderworn) {
      w *= 1 / (1 + (statsMap[it.id]?.totalWears || 0) * 0.35);
    }
    return Math.max(0.05, w);
  }

  function weightedPick(pool, existingItems, profile, excludeIds = []) {
    const excl = new Set(Array.isArray(excludeIds) ? excludeIds : [excludeIds].filter(Boolean));
    const candidates = pool.filter((x) => !excl.has(x.id));
    if (!candidates.length) return null;
    const weights = candidates.map((it) => scoreCandidate(it, existingItems, profile));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < candidates.length; i++) {
      r -= weights[i];
      if (r <= 0) return candidates[i];
    }
    return candidates[candidates.length - 1];
  }

  function getActivePool() {
    return state.items.filter((i) => i.status === 'active');
  }

  function getSlotPool(slotKey, profile) {
    const raw = getActivePool().filter((i) => classifySlot(i) === slotKey);
    return filterByClimate(raw, profile);
  }

  function generateAll() {
    const profile = getWeatherProfile(state.weather);
    const tops = getSlotPool('top', profile);
    const bottoms = getSlotPool('bottom', profile);
    const coats = getSlotPool('coat', profile);
    const dresses = getSlotPool('dress', profile);
    const shoes = getSlotPool('shoe', profile);
    const bags = getSlotPool('bag', profile);
    const accessories = getSlotPool('accessory', profile);

    const chosen = [];
    const missing = [];
    const curItems = () => chosen.map((c) => c.item);
    const usedIds = () => chosen.map((c) => c.item.id);

    // 1. Dress vs Top + Bottom (never force a thin dress in freezing weather if tops+bottoms exist)
    const dressChance = profile.band === 'hot' ? 0.45 : profile.band === 'mild' ? 0.32 : profile.band === 'cool' ? 0.2 : 0.08;
    const useDress = dresses.length > 0 && (
      (tops.length === 0 && bottoms.length === 0) ||
      (profile.band !== 'freezing' && Math.random() < dressChance)
    );

    if (useDress) {
      const d = weightedPick(dresses, curItems(), profile);
      if (d) chosen.push({ slotKey: 'dress', roleLabel: '连衣裙', item: d });
    } else {
      // In freezing weather (<6°C), support sandwich layering: base layer + mid warm layer if both exist
      if (profile.allowLayerMid && tops.length >= 2) {
        const baseCandidates = tops.filter((t) => BASE_LAYER_KEYWORDS.test(`${t.category} ${t.name}`) && !MID_LAYER_KEYWORDS.test(t.name));
        const midCandidates = tops.filter((t) => MID_LAYER_KEYWORDS.test(`${t.category} ${t.name}`));
        if (baseCandidates.length > 0 && midCandidates.length > 0) {
          const base = weightedPick(baseCandidates, curItems(), profile);
          if (base) chosen.push({ slotKey: 'top', roleLabel: '内搭', item: base });
          const mid = weightedPick(midCandidates, curItems(), profile, usedIds());
          if (mid) chosen.push({ slotKey: 'top', roleLabel: '保暖中层', item: mid });
        } else {
          const top = weightedPick(tops, curItems(), profile);
          if (top) chosen.push({ slotKey: 'top', roleLabel: '保暖上衣', item: top });
        }
      } else {
        const top = weightedPick(tops, curItems(), profile);
        if (top) chosen.push({ slotKey: 'top', roleLabel: profile.needCoat === 'must' ? '内搭' : '上衣', item: top });
      }
      if (!chosen.some((c) => c.slotKey === 'top')) {
        missing.push(profile.band === 'freezing' || profile.band === 'cold' ? '保暖上衣/内搭' : '上衣');
      }

      const bottom = weightedPick(bottoms, curItems(), profile, usedIds());
      if (bottom) {
        chosen.push({ slotKey: 'bottom', roleLabel: '下装', item: bottom });
      } else {
        missing.push(profile.band === 'freezing' || profile.band === 'cold' ? '保暖长裤/下装' : '下装');
      }
    }

    // 2. Coat / Outer layer
    if (profile.needCoat !== 'none') {
      const takeCoat = profile.needCoat === 'must' || (profile.needCoat === 'prefer' ? Math.random() < 0.88 : Math.random() < 0.35);
      if (takeCoat) {
        const coat = weightedPick(coats, curItems(), profile, usedIds());
        if (coat) {
          chosen.push({ slotKey: 'coat', roleLabel: profile.band === 'freezing' ? '厚外套' : '外套', item: coat });
        } else if (profile.needCoat === 'must') {
          missing.push(profile.band === 'freezing' ? '厚外套（羽绒服/大衣）' : '外套');
        }
      }
    }

    // 3. Shoes
    const shoe = weightedPick(shoes, curItems(), profile, usedIds());
    if (shoe) {
      chosen.push({ slotKey: 'shoe', roleLabel: '鞋履', item: shoe });
    } else if (getActivePool().length > 0) {
      missing.push('鞋履');
    }

    // 4. Warm accessory in cold/freezing weather (scarf / beanie / gloves)
    if (profile.wantWarmAcc && accessories.length > 0) {
      const warmAccs = accessories.filter((a) => WARM_ACC_KEYWORDS.test(`${a.category} ${a.name}`));
      const acc = weightedPick(warmAccs.length ? warmAccs : accessories, curItems(), profile, usedIds());
      if (acc) chosen.push({ slotKey: 'accessory', roleLabel: '保暖配饰', item: acc });
    }

    // 5. Bag
    const bag = weightedPick(bags, curItems(), profile, usedIds());
    if (bag) {
      chosen.push({ slotKey: 'bag', roleLabel: '包袋', item: bag });
    }

    // Order layers logically: Outer -> Mid/Base -> Dress -> Bottom -> Shoe -> Warm Acc -> Bag
    const orderRank = { 厚外套: 1, 外套: 1, 保暖中层: 2, 保暖上衣: 2, 内搭: 3, 上衣: 3, 连衣裙: 3, 下装: 4, 鞋履: 5, 保暖配饰: 6, 包袋: 7 };
    chosen.sort((a, b) => (orderRank[a.roleLabel] || 9) - (orderRank[b.roleLabel] || 9));

    picked = chosen;
    missingRoles = missing;
  }

  function swapSingle(slotIdx) {
    const entry = picked[slotIdx];
    if (!entry) return;
    const profile = getWeatherProfile(state.weather);
    const pool = getSlotPool(entry.slotKey, profile);
    const others = picked.filter((_, idx) => idx !== slotIdx).map((x) => x.item);
    const excludeIds = picked.map((x) => x.item.id);
    const next = weightedPick(pool, others, profile, excludeIds);
    if (!next) {
      showToast(`没有其他适合当前温度的「${entry.roleLabel}」可替换了`);
      return;
    }
    picked[slotIdx] = { ...entry, item: next };
  }

  function renderBody(root) {
    const profile = getWeatherProfile(state.weather);
    const w = state.weather;
    const loc = state.location;

    root.innerHTML = `
      <div class="sheet-head">
        <h3 class="sheet-title">今日穿搭 · 天气 × 风格</h3>
        <button class="text-pill-btn" id="ins-close">关闭</button>
      </div>

      <div class="form-stack">
        <!-- Weather & Location Box -->
        <div class="weather-box">
          <div class="weather-top">
            <div>
              <div style="display:flex;align-items:center;gap:6px;">
                <strong style="font-size:14.5px;">${loc ? esc(loc.name) : (w?.isManual ? '手动温度模式' : '未选择城市')}</strong>
                ${w && !w.isManual ? `<span class="soft-tag">${esc(w.desc)}</span>` : ''}
                ${w?.isManual ? `<span class="soft-tag">手动</span>` : ''}
              </div>
              <div style="font-size:11.5px;color:var(--ink-3);margin-top:2px;">
                ${weatherLoading
                  ? '正在获取当地实时天气...'
                  : w
                    ? `今日 ${w.min}°C ~ ${w.max}°C · 体感 ${w.feelsLike ?? w.temp}°C${w.rainProb ? ` · 降水 ${w.rainProb}%` : ''}`
                    : (weatherError || '选择所在地自动匹配实时温度与降雨')}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
              ${w ? `<div class="weather-temp">${w.temp}°</div>` : ''}
              <button type="button" class="text-pill-btn" id="btn-toggle-city">${cityPickerOpen ? '收起' : (loc ? '换城市' : '选城市')}</button>
            </div>
          </div>

          <div class="weather-advice">${esc(profile.advice)}</div>

          ${cityPickerOpen ? `
            <div style="border-top:1px solid var(--border);padding-top:10px;display:flex;flex-direction:column;gap:8px;">
              <div style="display:flex;gap:6px;">
                <input class="field-input" id="city-search-input" placeholder="输入城市名（如：苏州、东京、伦敦）" style="height:36px;font-size:13px;" />
                <button type="button" class="text-pill-btn primary" id="btn-city-search" style="height:36px;flex-shrink:0;">搜索</button>
                <button type="button" class="text-pill-btn" id="btn-geo-loc" style="height:36px;flex-shrink:0;" title="自动定位">定位</button>
              </div>
              <div id="city-search-results"></div>
              <div>
                <div class="filter-group-label">常用城市</div>
                <div class="filter-pills">
                  ${PRESET_CITIES.map((c, idx) => `
                    <button type="button" class="mini-pill ${loc?.name === c.name ? 'active' : ''}" data-preset-city="${idx}">${c.name}</button>
                  `).join('')}
                </div>
              </div>
              <div>
                <div class="filter-group-label">离线/手动选择今日温度</div>
                <div class="filter-pills">
                  ${MANUAL_WEATHER_BANDS.map((b, idx) => `
                    <button type="button" class="mini-pill ${w?.isManual && w?.manualId === b.id ? 'active' : ''}" data-manual-band="${idx}">${b.label}</button>
                  `).join('')}
                </div>
              </div>
            </div>
          ` : ''}
        </div>

        <!-- Style & Options -->
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
            <span class="field-label" style="margin:0;">穿搭风格偏好</span>
            <button type="button" class="mini-pill ${preferUnderworn ? 'active' : ''}" id="btn-ins-underworn">优先唤醒少穿</button>
          </div>
          <div class="filter-pills">
            ${['全部', ...STYLES].map((st) => `
              <button type="button" class="mini-pill ${selStyle === st ? 'active' : ''}" data-ins-style="${st}">${st === '全部' ? '不限风格' : st}</button>
            `).join('')}
          </div>
        </div>

        <!-- Generated Outfit Cards -->
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
            <span class="field-label" style="margin:0;">为你搭配的整套单品（点「换」可单件微调）</span>
            <span style="font-size:11.5px;color:var(--ink-3);">${picked.length} 件</span>
          </div>
          ${picked.length === 0
            ? `<div class="empty-state" style="padding:20px 0;"><p style="margin:0;">衣橱里暂无适合当前温度的在穿单品</p></div>`
            : `<div class="worn-strip">
                ${picked.map((entry, idx) => `
                  <div class="inspire-item">
                    <img src="${getItemPhoto(entry.item)}" alt="" />
                    <span class="inspire-slot-tag">${esc(entry.roleLabel)}</span>
                    <button type="button" class="swap-one-btn" data-swap-idx="${idx}">换</button>
                    <div class="worn-mini-name">${esc(entry.item.name)}</div>
                  </div>
                `).join('')}
              </div>`
          }
          ${missingRoles.length > 0 ? `
            <div class="inspire-missing-tip">
              衣橱中暂未匹配到适合当前气温的：<strong>${esc(missingRoles.join('、'))}</strong>（可先录入对应在穿单品，或检查其适用季节设置）。
            </div>
          ` : ''}
        </div>

        <div class="data-actions">
          <button type="button" class="outline-btn" id="btn-ins-reroll">整套换一换</button>
          <button type="button" class="outline-btn" id="btn-ins-save">存为搭配模板</button>
        </div>
        <button type="button" class="primary-btn accent" id="btn-ins-wear">今天就穿这套（一键打卡）</button>
      </div>
    `;

    // Bind handlers
    root.querySelector('#ins-close').onclick = closeSheet;
    root.querySelector('#btn-toggle-city').onclick = () => {
      cityPickerOpen = !cityPickerOpen;
      renderBody(root);
    };

    async function selectCity(cityObj) {
      state.location = cityObj;
      await storage.saveLocation(cityObj);
      cityPickerOpen = false;
      weatherLoading = true;
      weatherError = '';
      renderBody(root);
      try {
        await fetchWeatherForLocation(cityObj, true);
        weatherLoading = false;
        generateAll();
        showToast(`已切换至 ${cityObj.name}，按实时天气重新搭配`);
      } catch {
        weatherLoading = false;
        weatherError = '当前无法获取实时天气，可点「换城市」选手动温度档';
      }
      render();
      renderBody(root);
    }

    root.querySelectorAll('[data-preset-city]').forEach((btn) => {
      btn.onclick = () => selectCity(PRESET_CITIES[Number(btn.dataset.presetCity)]);
    });

    root.querySelectorAll('[data-manual-band]').forEach((btn) => {
      btn.onclick = () => {
        const b = MANUAL_WEATHER_BANDS[Number(btn.dataset.manualBand)];
        state.weather = {
          temp: b.temp,
          feelsLike: b.temp,
          min: b.min,
          max: b.max,
          desc: b.desc,
          rainProb: b.rainProb,
          isRain: false,
          fetchedAt: Date.now(),
          isManual: true,
          manualId: b.id
        };
        cityPickerOpen = false;
        generateAll();
        showToast(`已按「${b.label}」重新为你搭配`);
        renderBody(root);
      };
    });

    const searchBtn = root.querySelector('#btn-city-search');
    const searchInput = root.querySelector('#city-search-input');
    if (searchBtn && searchInput) {
      const doSearch = async () => {
        const q = searchInput.value.trim();
        if (!q) return;
        const resBox = root.querySelector('#city-search-results');
        resBox.innerHTML = `<div style="font-size:12px;color:var(--ink-3);padding:4px 0;">正在搜索「${esc(q)}」...</div>`;
        try {
          const list = await searchCities(q);
          if (!list.length) {
            resBox.innerHTML = `<div style="font-size:12px;color:var(--ink-3);padding:4px 0;">未找到匹配城市，试试输入城市全称或拼音</div>`;
            return;
          }
          resBox.innerHTML = `
            <div class="city-results">
              ${list.map((c, idx) => `
                <button type="button" class="city-row" data-found-city="${idx}">
                  <span><strong>${esc(c.name)}</strong> <small style="color:var(--ink-3);margin-left:4px;">${esc(c.sub)}</small></span>
                  <span style="font-size:11.5px;color:var(--accent);">选择</span>
                </button>
              `).join('')}
            </div>
          `;
          resBox.querySelectorAll('[data-found-city]').forEach((b) => {
            b.onclick = () => selectCity(list[Number(b.dataset.foundCity)]);
          });
        } catch {
          resBox.innerHTML = `<div style="font-size:12px;color:var(--danger);padding:4px 0;">网络异常，可使用下方手动温度档</div>`;
        }
      };
      searchBtn.onclick = doSearch;
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); doSearch(); }
      });
    }

    const geoBtn = root.querySelector('#btn-geo-loc');
    if (geoBtn) {
      geoBtn.onclick = () => {
        if (!navigator.geolocation) {
          showToast('当前浏览器不支持定位，请直接选城市');
          return;
        }
        geoBtn.textContent = '定位中...';
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            selectCity({
              name: '当前位置',
              sub: `${pos.coords.latitude.toFixed(2)}, ${pos.coords.longitude.toFixed(2)}`,
              lat: pos.coords.latitude,
              lon: pos.coords.longitude
            });
          },
          () => {
            geoBtn.textContent = '定位';
            showToast('未获得定位权限，直接点选或搜索城市即可');
          },
          { timeout: 8000 }
        );
      };
    }

    root.querySelectorAll('[data-ins-style]').forEach((btn) => {
      btn.onclick = async () => {
        selStyle = btn.dataset.insStyle;
        state.preferredStyle = selStyle;
        await storage.savePreferredStyle(selStyle);
        generateAll();
        render();
        renderBody(root);
      };
    });

    root.querySelector('#btn-ins-underworn').onclick = () => {
      preferUnderworn = !preferUnderworn;
      generateAll();
      renderBody(root);
    };

    root.querySelectorAll('[data-swap-idx]').forEach((btn) => {
      btn.onclick = () => {
        swapSingle(Number(btn.dataset.swapIdx));
        renderBody(root);
      };
    });

    root.querySelector('#btn-ins-reroll').onclick = () => {
      generateAll();
      renderBody(root);
    };

    root.querySelector('#btn-ins-save').onclick = async () => {
      if (!picked.length) return;
      const defaultTitle = `${selStyle === '全部' ? '灵感' : selStyle}${state.weather ? ` · ${state.weather.temp}°C` : ''}`;
      const name = prompt('给这套搭配起个名字：', defaultTitle)?.trim();
      if (!name) return;
      const prof = getWeatherProfile(state.weather);
      const outfit = {
        id: uid('outfit'),
        name,
        seasons: prof.seasons,
        itemIds: picked.map((x) => x.item.id),
        note: state.weather ? `${state.location?.name || ''} ${state.weather.temp}°C ${state.weather.desc}`.trim() : '智能搭配生成',
        isDemo: false,
        createdAt: Date.now()
      };
      await storage.saveOutfit(outfit);
      state.outfits.unshift(outfit);
      showToast(`已保存搭配「${name}」`);
      render();
    };

    root.querySelector('#btn-ins-wear').onclick = async () => {
      if (!picked.length) return;
      const t = todayStr();
      const existing = state.logsMap[t] || { date: t, itemIds: [], note: '', photo: '' };
      const merged = Array.from(new Set([...(existing.itemIds || []), ...picked.map((x) => x.item.id)]));
      const autoWeatherNote = state.weather
        ? `${state.location?.name || ''} ${state.weather.temp}°C ${state.weather.desc}${selStyle !== '全部' ? ` · ${selStyle}` : ''}`.trim()
        : '';
      const nextLog = {
        ...existing,
        date: t,
        itemIds: merged,
        note: existing.note || autoWeatherNote,
        isDemo: false
      };
      await storage.saveLog(nextLog);
      state.logsMap[t] = nextLog;
      closeSheet();
      showToast(`已将这套 ${picked.length} 件单品记入今日穿搭`);
      render();
    };
  }

  generateAll();
  openSheet('<div id="inspire-root"></div>', async (root) => {
    renderBody(root);
    if (state.location && (!state.weather || state.weather.isManual)) {
      weatherLoading = true;
      renderBody(root);
      try {
        await fetchWeatherForLocation(state.location);
        weatherLoading = false;
        generateAll();
        render();
      } catch {
        weatherLoading = false;
        weatherError = '当前离线，可点「换城市」使用手动温度档';
      }
      renderBody(root);
    }
  });
}

function openCategoryManager() {
  const countByCat = {};
  for (const it of state.items) {
    countByCat[it.category] = (countByCat[it.category] || 0) + 1;
  }

  openSheet(`
    <div class="sheet-head">
      <h3 class="sheet-title">管理衣橱品类</h3>
      <button class="text-pill-btn" id="cat-close">完成</button>
    </div>
    <div class="form-stack">
      <div style="display:flex;gap:8px;">
        <input class="field-input" id="new-cat-input" placeholder="输入新品类名（如：卫衣、运动服、帽子）" />
        <button type="button" class="text-pill-btn primary" id="btn-add-cat" style="height:42px;padding:0 16px;flex-shrink:0;">添加</button>
      </div>
      <div class="cat-manage-list">
        ${state.categories.map((c) => {
          const cnt = countByCat[c] || 0;
          return `
            <div class="cat-manage-row">
              <div>
                <strong style="font-size:14px;">${esc(c)}</strong>
                <span style="font-size:12px;color:var(--ink-3);margin-left:6px;">${cnt} 件</span>
              </div>
              <div style="display:flex;gap:6px;">
                <button type="button" class="text-pill-btn" data-rename-cat="${esc(c)}">改名</button>
                ${state.categories.length > 1 ? `<button type="button" class="text-pill-btn" style="color:var(--danger);" data-del-cat="${esc(c)}">删除</button>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `, (root) => {
    root.querySelector('#cat-close').onclick = closeSheet;

    const doAdd = async () => {
      const inp = root.querySelector('#new-cat-input');
      const name = inp.value.trim();
      if (!name) return;
      if (name === '全部') { showToast('不能使用「全部」作为品类名'); return; }
      if (state.categories.includes(name)) { showToast('该品类已存在'); return; }
      state.categories.push(name);
      await storage.saveCategories(state.categories);
      showToast(`已添加品类「${name}」`);
      render();
      openCategoryManager();
    };
    root.querySelector('#btn-add-cat').onclick = doAdd;
    root.querySelector('#new-cat-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); doAdd(); }
    });

    root.querySelectorAll('[data-rename-cat]').forEach((btn) => {
      btn.onclick = async () => {
        const oldName = btn.dataset.renameCat;
        const raw = prompt(`将品类「${oldName}」重命名为：`, oldName);
        const newName = (raw || '').trim();
        if (!newName || newName === oldName) return;
        if (newName === '全部' || state.categories.includes(newName)) {
          showToast('品类名无效或已存在');
          return;
        }
        state.categories = state.categories.map((c) => (c === oldName ? newName : c));
        await storage.saveCategories(state.categories);
        for (const it of state.items) {
          if (it.category === oldName) {
            it.category = newName;
            await storage.saveItem(it);
          }
        }
        if (state.category === oldName) state.category = newName;
        showToast(`已将「${oldName}」改为「${newName}」`);
        render();
        openCategoryManager();
      };
    });

    root.querySelectorAll('[data-del-cat]').forEach((btn) => {
      btn.onclick = async () => {
        const target = btn.dataset.delCat;
        const cnt = countByCat[target] || 0;
        const fallback = state.categories.find((c) => c !== target);
        if (cnt > 0) {
          if (!confirm(`「${target}」下还有 ${cnt} 件衣服，删除后这些衣服会自动归入「${fallback}」，确定删除吗？`)) return;
          for (const it of state.items) {
            if (it.category === target) {
              it.category = fallback;
              await storage.saveItem(it);
            }
          }
        }
        state.categories = state.categories.filter((c) => c !== target);
        await storage.saveCategories(state.categories);
        if (state.category === target) state.category = '全部';
        showToast(`已删除品类「${target}」`);
        render();
        openCategoryManager();
      };
    });
  });
}

// ---- Bootstrap ----
async function reloadAll() {
  const data = await storage.loadAll();
  state.items = data.items;
  state.logsMap = data.logsMap;
  state.outfits = data.outfits;
  state.categories = data.categories;
  state.brands = data.brands || [];
  state.location = data.location;
  state.preferredStyle = data.preferredStyle || '全部';
  render();
  if (state.location && !state.weather) {
    fetchWeatherForLocation(state.location)
      .then(() => { if (state.tab === 'outfits') render(); })
      .catch(() => {});
  }
}

document.querySelectorAll('.tab-item').forEach((btn) => {
  btn.onclick = () => {
    state.tab = btn.dataset.tab;
    render();
  };
});

document.getElementById('fab-btn').onclick = () => openQuickMenu();

if ('serviceWorker' in navigator) {
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    refreshing = true;
    location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      reg.update().catch(() => {});
    }).catch(() => {});
  });
}

storage.init().then(reloadAll);
