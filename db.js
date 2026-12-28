// IndexedDB storage layer + image compressor + backup + starter seed data

const DB_NAME = 'suyi_closet_db';
const DB_VERSION = 1;

export const DEFAULT_CATEGORIES = ['上衣', '外套', '下装', '连衣裙', '鞋履', '包袋', '配饰'];
export const CATEGORIES = [...DEFAULT_CATEGORIES];
export const SEASONS = ['春', '夏', '秋', '冬'];
export const STYLES = ['极简通勤', '法式优雅', '休闲松弛', '复古学院', '运动活力', '甜美温柔'];
export const PRESET_CITIES = [
  { name: '上海', sub: '中国', lat: 31.2222, lon: 121.4581 },
  { name: '北京', sub: '中国', lat: 39.9042, lon: 116.4074 },
  { name: '深圳', sub: '中国', lat: 22.5431, lon: 114.0579 },
  { name: '广州', sub: '中国', lat: 23.1291, lon: 113.2644 },
  { name: '杭州', sub: '中国', lat: 30.2741, lon: 120.1551 },
  { name: '成都', sub: '中国', lat: 30.5728, lon: 104.0668 },
  { name: '南京', sub: '中国', lat: 32.0603, lon: 118.7969 },
  { name: '新加坡', sub: '新加坡', lat: 1.3521, lon: 103.8198 },
  { name: '雅加达', sub: '印尼', lat: -6.2088, lon: 106.8456 }
];
export const STATUSES = [
  { key: 'active', label: '在穿' },
  { key: 'idle', label: '闲置' },
  { key: 'retired', label: '断舍离' }
];

export const COLORS = [
  { name: '米白', hex: '#F3EFE6' },
  { name: '纯白', hex: '#FFFFFF' },
  { name: '燕麦', hex: '#D8CCBA' },
  { name: '卡其', hex: '#B99C7B' },
  { name: '焦糖', hex: '#9A6B4C' },
  { name: '浅灰', hex: '#C6C5C1' },
  { name: '炭黑', hex: '#262423' },
  { name: '藏青', hex: '#2E3B4E' },
  { name: '丹宁蓝', hex: '#6F88A2' },
  { name: '鼠尾草', hex: '#7A9182' },
  { name: '酒红', hex: '#7E3B40' },
  { name: '粉杏', hex: '#E6C6BE' }
];

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('items')) {
        db.createObjectStore('items', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('logs')) {
        db.createObjectStore('logs', { keyPath: 'date' }); // YYYY-MM-DD
      }
      if (!db.objectStoreNames.contains('outfits')) {
        db.createObjectStore('outfits', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function getAll(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function putOne(storeName, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteOne(storeName, key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function clearStore(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

// Compress uploaded image to lightweight JPEG (~70-130KB) so storage stays tiny
export function compressImage(file, maxEdge = 900, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('解析图片失败'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxEdge || height > maxEdge) {
          if (width >= height) {
            height = Math.round((height * maxEdge) / width);
            width = maxEdge;
          } else {
            width = Math.round((width * maxEdge) / height);
            height = maxEdge;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#F7F5F1';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// Elegant SVG garment illustration placeholder (used for items without photos & demo seeds)
export function makeGarmentIllustration(category, colorHex = '#D8CCBA', label = '') {
  const stroke = isLightColor(colorHex) ? '#57534E' : 'rgba(255,255,255,0.45)';
  const bg = '#F4F1EB';
  let shape = '';
  switch (category) {
    case '外套':
      shape = `<path d="M98 76 L132 62 L150 86 L168 62 L202 76 L236 124 L212 146 L196 126 L196 244 L104 244 L104 126 L88 146 L64 124 Z" fill="${colorHex}" stroke="${stroke}" stroke-width="2.6" stroke-linejoin="round"/>
               <path d="M150 86 L150 244 M132 62 L150 110 L168 62" fill="none" stroke="${stroke}" stroke-width="2.2"/>`;
      break;
    case '下装':
      shape = `<path d="M106 66 L194 66 L204 244 L162 244 L150 142 L138 244 L96 244 Z" fill="${colorHex}" stroke="${stroke}" stroke-width="2.6" stroke-linejoin="round"/>
               <path d="M105 84 L195 84 M150 66 L150 106" fill="none" stroke="${stroke}" stroke-width="2"/>`;
      break;
    case '连衣裙':
      shape = `<path d="M122 64 L136 64 L150 84 L164 64 L178 64 L186 122 L214 244 L86 244 L114 122 Z" fill="${colorHex}" stroke="${stroke}" stroke-width="2.6" stroke-linejoin="round"/>
               <path d="M114 124 L186 124" fill="none" stroke="${stroke}" stroke-width="2"/>`;
      break;
    case '鞋履':
      shape = `<path d="M78 188 C78 168 94 146 112 142 L144 156 C164 166 198 164 218 176 C228 182 230 198 220 206 L84 206 C79 206 78 196 78 188 Z" fill="${colorHex}" stroke="${stroke}" stroke-width="2.6" stroke-linejoin="round"/>
               <path d="M84 206 L220 206 L220 214 L84 214 Z" fill="#1C1917" opacity="0.22"/>`;
      break;
    case '包袋':
      shape = `<path d="M118 118 C118 82 182 82 182 118" fill="none" stroke="${stroke}" stroke-width="4" stroke-linecap="round"/>
               <rect x="86" y="116" width="128" height="114" rx="14" fill="${colorHex}" stroke="${stroke}" stroke-width="2.6"/>
               <path d="M86 156 L214 156" fill="none" stroke="${stroke}" stroke-width="2"/>`;
      break;
    case '配饰':
      shape = `<circle cx="150" cy="152" r="56" fill="none" stroke="${colorHex}" stroke-width="14"/>
               <circle cx="150" cy="152" r="56" fill="none" stroke="${stroke}" stroke-width="2"/>
               <circle cx="150" cy="96" r="9" fill="${colorHex}" stroke="${stroke}" stroke-width="2"/>`;
      break;
    default: // 上衣
      shape = `<path d="M104 78 L130 66 C140 80 160 80 170 66 L196 78 L230 116 L206 138 L192 122 L192 236 L108 236 L108 122 L94 138 L70 116 Z" fill="${colorHex}" stroke="${stroke}" stroke-width="2.6" stroke-linejoin="round"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 320">
    <rect width="300" height="320" fill="${bg}"/>
    <circle cx="150" cy="156" r="98" fill="#FFFFFF" opacity="0.55"/>
    ${shape}
    ${label ? `<text x="150" y="292" text-anchor="middle" font-size="12" fill="#A8A29E" font-family="-apple-system,PingFang SC,sans-serif">${label}</text>` : ''}
  </svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function isLightColor(hex) {
  const clean = (hex || '#FFFFFF').replace('#', '');
  const n = parseInt(clean, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (r * 299 + g * 587 + b * 114) / 1000 > 175;
}

function fmtOffsetDate(daysAgo) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function seedDemoDataIfFirstRun() {
  const metaList = await getAll('meta');
  if (metaList.some((m) => m.key === 'seeded')) return;

  const seedItems = [
    {
      id: 'demo_1',
      name: '燕麦色羊绒圆领毛衣',
      category: '上衣',
      seasons: ['秋', '冬'],
      styles: ['极简通勤', '休闲松弛'],
      color: '燕麦',
      colorHex: '#D8CCBA',
      brand: 'COS',
      price: 890,
      purchaseDate: '2026-10-12',
      initialWears: 8,
      status: 'active',
      note: '非常百搭，单穿或内搭大衣都很舒服',
      photo: makeGarmentIllustration('上衣', '#D8CCBA'),
      isDemo: true,
      createdAt: Date.now() - 80000
    },
    {
      id: 'demo_2',
      name: '焦糖色双面呢长大衣',
      category: '外套',
      seasons: ['冬'],
      styles: ['极简通勤', '法式优雅'],
      color: '焦糖',
      colorHex: '#9A6B4C',
      brand: 'Massimo Dutti',
      price: 1690,
      purchaseDate: '2026-11-01',
      initialWears: 5,
      status: 'active',
      note: '版型挺括，通勤很有气场',
      photo: makeGarmentIllustration('外套', '#9A6B4C'),
      isDemo: true,
      createdAt: Date.now() - 70000
    },
    {
      id: 'demo_3',
      name: '炭黑色高腰直筒西裤',
      category: '下装',
      seasons: ['春', '秋', '冬'],
      styles: ['极简通勤'],
      color: '炭黑',
      colorHex: '#262423',
      brand: 'UNIQLO U',
      price: 299,
      purchaseDate: '2026-09-05',
      initialWears: 15,
      status: 'active',
      note: '年度回本王，一周至少穿两天',
      photo: makeGarmentIllustration('下装', '#262423'),
      isDemo: true,
      createdAt: Date.now() - 60000
    },
    {
      id: 'demo_4',
      name: '水洗丹宁直筒牛仔裤',
      category: '下装',
      seasons: ['春', '夏', '秋', '冬'],
      styles: ['休闲松弛', '复古学院'],
      color: '丹宁蓝',
      colorHex: '#6F88A2',
      brand: "Levi's",
      price: 599,
      purchaseDate: '2026-05-18',
      initialWears: 11,
      status: 'active',
      note: '周末休闲首选',
      photo: makeGarmentIllustration('下装', '#6F88A2'),
      isDemo: true,
      createdAt: Date.now() - 50000
    },
    {
      id: 'demo_5',
      name: '纯白法式宽松牛津衬衫',
      category: '上衣',
      seasons: ['春', '秋'],
      styles: ['极简通勤', '法式优雅', '复古学院'],
      color: '纯白',
      colorHex: '#FFFFFF',
      brand: 'MUJI',
      price: 248,
      purchaseDate: '2026-04-08',
      initialWears: 12,
      status: 'active',
      note: '叠穿毛衣露领口很好看',
      photo: makeGarmentIllustration('上衣', '#FFFFFF'),
      isDemo: true,
      createdAt: Date.now() - 40000
    },
    {
      id: 'demo_6',
      name: '鼠尾草绿真丝吊带长裙',
      category: '连衣裙',
      seasons: ['夏'],
      styles: ['法式优雅', '甜美温柔'],
      color: '鼠尾草',
      colorHex: '#7A9182',
      brand: 'SimpleRetro',
      price: 680,
      purchaseDate: '2026-06-20',
      initialWears: 0,
      status: 'active',
      note: '买回来一直没找到合适场合穿',
      photo: makeGarmentIllustration('连衣裙', '#7A9182'),
      isDemo: true,
      createdAt: Date.now() - 30000
    },
    {
      id: 'demo_7',
      name: '黑色小牛皮乐福鞋',
      category: '鞋履',
      seasons: ['春', '秋', '冬'],
      styles: ['极简通勤', '复古学院', '法式优雅'],
      color: '炭黑',
      colorHex: '#262423',
      brand: 'Sam Edelman',
      price: 780,
      purchaseDate: '2026-09-22',
      initialWears: 14,
      status: 'active',
      note: '不磨脚，通勤百搭',
      photo: makeGarmentIllustration('鞋履', '#262423'),
      isDemo: true,
      createdAt: Date.now() - 20000
    },
    {
      id: 'demo_8',
      name: '卡其色通勤托特包',
      category: '包袋',
      seasons: ['春', '夏', '秋', '冬'],
      styles: ['极简通勤', '休闲松弛'],
      color: '卡其',
      colorHex: '#B99C7B',
      brand: 'Songmont',
      price: 1280,
      purchaseDate: '2026-08-15',
      initialWears: 18,
      status: 'active',
      note: '能放下 13 寸电脑和雨伞',
      photo: makeGarmentIllustration('包袋', '#B99C7B'),
      isDemo: true,
      createdAt: Date.now() - 10000
    }
  ];

  const seedOutfits = [
    {
      id: 'demo_outfit_1',
      name: '冬日焦糖通勤装',
      seasons: ['冬'],
      itemIds: ['demo_2', 'demo_1', 'demo_3', 'demo_7', 'demo_8'],
      note: '降温最稳的一套，显高利落',
      isDemo: true,
      createdAt: Date.now() - 5000
    },
    {
      id: 'demo_outfit_2',
      name: '白衬衫叠穿休闲风',
      seasons: ['秋', '冬'],
      itemIds: ['demo_1', 'demo_5', 'demo_4', 'demo_7'],
      note: '周五和周末咖啡店常用',
      isDemo: true,
      createdAt: Date.now() - 3000
    }
  ];

  const seedLogs = [
    {
      date: fmtOffsetDate(0),
      itemIds: ['demo_2', 'demo_1', 'demo_3', 'demo_7', 'demo_8'],
      note: '今天降温，羊绒毛衣配大衣刚刚好',
      photo: '',
      isDemo: true
    },
    {
      date: fmtOffsetDate(2),
      itemIds: ['demo_1', 'demo_5', 'demo_4', 'demo_7'],
      note: '衬衫叠穿毛衣，轻松舒适',
      photo: '',
      isDemo: true
    },
    {
      date: fmtOffsetDate(4),
      itemIds: ['demo_2', 'demo_5', 'demo_3', 'demo_7', 'demo_8'],
      note: '开会日，利落黑白配',
      photo: '',
      isDemo: true
    },
    {
      date: fmtOffsetDate(7),
      itemIds: ['demo_1', 'demo_3', 'demo_7', 'demo_8'],
      note: '日常通勤',
      photo: '',
      isDemo: true
    }
  ];

  for (const it of seedItems) await putOne('items', it);
  for (const ofit of seedOutfits) await putOne('outfits', ofit);
  for (const lg of seedLogs) await putOne('logs', lg);
  await putOne('meta', { key: 'seeded', value: true });
}

export const storage = {
  async init() {
    await openDB();
    await seedDemoDataIfFirstRun();
  },

  async loadAll() {
    const [items, logs, outfits, metaList] = await Promise.all([
      getAll('items'),
      getAll('logs'),
      getAll('outfits'),
      getAll('meta')
    ]);
    items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    outfits.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const logsMap = {};
    for (const lg of logs) logsMap[lg.date] = lg;
    const catMeta = metaList.find((m) => m.key === 'categories');
    const categories = Array.isArray(catMeta?.value) && catMeta.value.length > 0
      ? catMeta.value
      : [...DEFAULT_CATEGORIES];
    const locMeta = metaList.find((m) => m.key === 'location');
    const styleMeta = metaList.find((m) => m.key === 'preferredStyle');
    const brandMeta = metaList.find((m) => m.key === 'brands');
    const savedBrands = Array.isArray(brandMeta?.value) ? brandMeta.value : [];
    return {
      items,
      logsMap,
      outfits,
      categories,
      brands: savedBrands,
      location: locMeta?.value || null,
      preferredStyle: styleMeta?.value || '全部'
    };
  },

  saveCategories: (categories) => putOne('meta', { key: 'categories', value: categories }),
  saveBrands: (brands) => putOne('meta', { key: 'brands', value: brands }),
  saveLocation: (loc) => putOne('meta', { key: 'location', value: loc }),
  savePreferredStyle: (style) => putOne('meta', { key: 'preferredStyle', value: style }),
  saveItem: (item) => putOne('items', item),
  deleteItem: (id) => deleteOne('items', id),
  saveLog: (log) => putOne('logs', log),
  deleteLog: (date) => deleteOne('logs', date),
  saveOutfit: (outfit) => putOne('outfits', outfit),
  deleteOutfit: (id) => deleteOne('outfits', id),

  async clearDemoData() {
    const { items, logsMap, outfits } = await this.loadAll();
    for (const it of items) if (it.isDemo) await deleteOne('items', it.id);
    for (const ofit of outfits) if (ofit.isDemo) await deleteOne('outfits', ofit.id);
    for (const lg of Object.values(logsMap)) if (lg.isDemo) await deleteOne('logs', lg.date);
  },

  async exportJSON() {
    const [items, logs, outfits, metaList] = await Promise.all([
      getAll('items'),
      getAll('logs'),
      getAll('outfits'),
      getAll('meta')
    ]);
    const catMeta = metaList.find((m) => m.key === 'categories');
    const categories = Array.isArray(catMeta?.value) && catMeta.value.length > 0
      ? catMeta.value
      : [...DEFAULT_CATEGORIES];
    const brandMeta = metaList.find((m) => m.key === 'brands');
    const brands = Array.isArray(brandMeta?.value) ? brandMeta.value : [];
    return JSON.stringify(
      {
        app: 'suyi-closet',
        version: 2,
        exportedAt: new Date().toISOString(),
        categories,
        brands,
        items,
        logs,
        outfits
      },
      null,
      2
    );
  },

  async importJSON(rawText) {
    const parsed = JSON.parse(rawText);
    if (!parsed || !Array.isArray(parsed.items)) {
      throw new Error('备份文件格式不正确');
    }
    await Promise.all([clearStore('items'), clearStore('logs'), clearStore('outfits')]);
    for (const it of parsed.items) await putOne('items', it);
    for (const lg of parsed.logs || []) await putOne('logs', lg);
    for (const ofit of parsed.outfits || []) await putOne('outfits', ofit);
    if (Array.isArray(parsed.categories) && parsed.categories.length > 0) {
      await putOne('meta', { key: 'categories', value: parsed.categories });
    }
    if (Array.isArray(parsed.brands) && parsed.brands.length > 0) {
      await putOne('meta', { key: 'brands', value: parsed.brands });
    }
    await putOne('meta', { key: 'seeded', value: true });
  }
};
