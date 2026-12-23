// Menu supplied by the restaurant. Existing IDs link entries to their older defaults.
const MENU_VERSION = 4;
const bread = ['شامي', 'بلدي'];
const sizes = ['صغير', 'وسط', 'كبير'];

// Naming conventions requested by the restaurant:
// - Every sandwich starts with "س/"
// - Every box/plate starts with "علبة "
function isSandwichCategory(category) {
  const key = menuTextKey(category);
  if (!key) return false;
  if (key.includes('سندوتش') || key.includes('ساندوتش')) return true;
  return key === menuTextKey('الشرقي') ||
    key === menuTextKey('القسم السوري') ||
    key === menuTextKey('كبدة وسجق') ||
    key === menuTextKey('كبدة وسجق وحواوشي') ||
    key === menuTextKey('قسم الأومليت والبيض');
}

function isBoxCategory(category) {
  const key = menuTextKey(category);
  if (!key) return false;
  const boxesKey = menuTextKey('العلب');
  return key === boxesKey || key.startsWith(`${boxesKey} `);
}

function normalizeSandwichName(name) {
  const text = String(name || '').trim();
  if (!text) return text;
  const label = text.replace(/^(?:س\s*\/\s*)+/, '').trim();
  return label ? `س/${label}` : text;
}

function normalizeBoxName(name) {
  const text = String(name || '').trim();
  if (!text) return text;
  let label = text;
  for (let pass = 0; pass < 4; pass++) {
    const next = label.replace(/^(?:طبق|علب[ةه])(?:\s+|$)/, '').trim();
    if (next === label) break;
    label = next;
  }
  return label ? `علبة ${label}` : text;
}

function formatCatalogProductName(name, category) {
  if (isSandwichCategory(category)) return normalizeSandwichName(name);
  if (isBoxCategory(category)) return normalizeBoxName(name);
  return String(name || '').trim();
}

// Previous v1 menu defaults so upgrades refresh unchanged prices/names without
// overwriting custom edits made by the cashier.
const V1_POTATO_DEFAULTS = new Map([
  ['بطاطس صوابع شامي', 12], ['بطاطس صوابع بلدي', 13],
  ['بطاطس شيبسي شامي', 12], ['بطاطس شيبسي بلدي', 13],
  ['بطاطس مهروسة شامي', 12], ['بطاطس مهروسة بلدي', 13],
  ['بطاطس بانيه شامي', 12], ['بطاطس بانيه بلدي', 13],
  ['بطاطس كاتشب شامي', 13], ['بطاطس كاتشب بلدي', 14],
  ['بطاطس مايونيز شامي', 13], ['بطاطس مايونيز بلدي', 14]
]);

const V1_SYRIAN_RENAMES = new Map([
  ['بطاطس طعمية سوري رومي', {name: 'بطاطس سوري رومي', oldPrice: 35}],
  ['بطاطس طعمية شيدر', {name: 'بطاطس سوري شيدر', oldPrice: 35}],
  ['بطاطس طعمية موتزاريلا', {name: 'بطاطس سوري موتزاريلا', oldPrice: 35}],
  ['بطاطس سادة', {name: 'بطاطس سوري', oldPrice: 20}],
  ['بطاطس ميكس جبن', {name: 'بطاطس سوري ميكس جبن', oldPrice: 35}]
]);

const menu = [
  ['foul', 'سندوتشات الفول', bread, [
    ['فول', [10,11], 'f001'], ['فول الواحي', [10,11], 'f003'],
    ['فول مخصوص', [11,12], 'f005'], ['فول اسكندراني', [11,12], 'f007'],
    ['فول صلصة', [11,12], 'f009'], ['فول زبدة', [12,13], 'f011'],
    ['فول أومليت', [20,22], 'f013'], ['فول على بيض', [18,20], 'f015'],
    ['فول على باذنجان', [12,13], 'f017'], ['فول على بابا غنوج', [12,13], 'f019'],
    ['فول سويسيس', [20,21], 'f021'], ['فول سجق', [25,26], 'f023'],
    ['فول بشطرمة', [25,26], 'f025'], ['فول بالفلفل', [11,12], 'f027'],
    ['فول حار', [11,12], 'f029'], ['فول على بطاطس', [15,16], 'f031'],
    ['فول زيت زيتون', [11,12], 'f033']
  ]],
  ['boxes', 'العلب', sizes, [
    ['فول سادة', [10,15,20], 'e001'], ['فول مدمس', [10,15,22]],
    ['فول زبدة', [12,17,22], 'e007'], ['فول حار', [12,17,22], 'e010'],
    ['فول صلصة', [12,17,22], 'e013'], ['فول اسكندراني', [12,17,22], 'e016'],
    ['فول سجق', [20,25,30], 'e019'], ['فول سويسيس', [20,25,30], 'e022'],
    ['فول بسطرمة', [20,25,30], 'e025'], ['فول بيض مقلي', [20,25,30], 'e028'],
    ['فول بيض مسلوق', [20,25,30], 'e031'], ['بابا غنوج', [12,17,25], 'e034'],
    ['مسقعة', [12,17,25], 'e037'], ['مسقعة سجق', [20,25,30], 'e040'],
    ['شكشوكة', [15,20,25], 'e043'], ['جبنة قديمة', [12,17,20], 'e046'],
    ['جبنة قريش', [12,17,20], 'e049'], ['مهروسة', [12,17,20], 'e052'],
    ['مهروسة زبدة', [15,20,25], 'e055'], ['مهروسة بيض مسلوق', [20,25,30], 'e058']
  ]],
  ['falafel', 'سندوتشات الطعمية', bread, [
    ['طعمية', [10,11], 't001'], ['طعمية مخصوص', [11,12], 't003'],
    ['طعمية ميكس', [13,14], 't005'], ['طعمية محشية', [11,12], 't007'],
    ['طعمية عين كتكوت', [20,22], 't009'], ['طعمية على بيض', [18,20], 't011'],
    ['طعمية على جبنة قديمة', [12,13], 't013'], ['طعمية على جبنة قريش', [12,13], 't015'],
    ['طعمية على بسطرمة', [20,22], 't017'], ['طعمية على سويسيس', [20,22], 't019'],
    ['طعمية على بابا غنوج', [12,13], 't021'], ['طعمية على مسقعة', [12,13], 't023'],
    ['طعمية على باذنجان', [12,13], 't025'], ['طعمية على بطاطس', [15,16], 't027'],
    ['طعمية على أومليت', [20,21], 't029'], ['طعمية كبري', [15,17]],
    ['طعمية شيدر', [15,17], 't033'], ['طعمية رومي', [15,17], 't035'],
    ['طعمية موتزاريلا', [15,17], 't037']
  ]],
  ['potato', 'سندوتشات البطاطس', bread, [
    ['بطاطس صوابع', [14,15]], ['بطاطس شيبسي', [14,15]], ['بطاطس مهروسة', [14,15]],
    ['بطاطس بانيه', [14,15]], ['بطاطس بازوكا', [25,27]], ['بطاطس كاتشب', [15,16]],
    ['بطاطس مايونيز', [15,16]], ['بطاطس موتزاريلا', [20,21]], ['بطاطس كاتشب ومايونيز', [15,16]],
    ['بطاطس على بابا غنوج', [15,16]], ['بطاطس على الباذنجان', [15,16]],
    ['بطاطس على جبنة قديمة', [15,16]], ['بطاطس جبنة قريش', [15,16]],
    ['بطاطس على رومي', [20,21]], ['بطاطس شيدر', [20,21]], ['بطاطس ميكس جبن', [25,26]],
    ['بطاطس أومليت', [25,26]], ['بطاطس بيض مسلوق', [20,21]],
    ['مهروسة على أومليت', [25,26]], ['مهروسة بالبيض', [20,21]], ['مهروسة زبدة', [15,16]]
  ]],
  ['syrian', 'القسم السوري', [], [
    ['جبنة مقلية سوري', 35, 'sv001'], ['بطاطس سوري رومي', 35, 'sv002'],
    ['بطاطس سوري شيدر', 35, 'sv003'], ['بطاطس سوري موتزاريلا', 35, 'sv004'],
    ['طعمية سوري', 20, 'sv005'], ['بطاطس سوري', 25, 'sv006'], ['بطاطس سوري ميكس جبن', 35, 'sv007']
  ]],
  ['liver', 'سندوتشات كبدة وسجق', [], [
    ['كبدة اسكندراني بلدي', 25, 'kh001'],
    ['حواوشي', [35,50], [null,null], ['صغير','كبير']],
    ['كبدة اسكندراني فينو', 30, 'kh002'],
    ['شاورما فراخ سوري', 70, 'kh003'], ['سجق بلدي', 25, 'kh004'],
    ['استربس', 85, 'kh005'], ['بانيه', 50, 'kh006']
  ]],
  ['omelet', 'قسم الأومليت والبيض', bread, [
    ['أومليت سادة', [16,18], 'o001'], ['أومليت رومي', [20,21], 'o003'],
    ['أومليت سجق', [25,26], 'o005'], ['أومليت بشطرمة', [25,26], 'o007'],
    ['أومليت سويسيس', [25,26], 'o009'], ['أومليت موتزاريلا', [20,21], 'o011'],
    ['بيض أومليت خالطة', [18,20], 'o013'], ['بيض أومليت بيتزا', [25,26], 'o015'],
    ['أومليت أباتشي', [27,30], 'o017'], ['أومليت ميكس جبن', [25,26], 'o019'],
    ['أومليت زبدة', [17,18], 'o021'], ['بيض مسلوق مدحرج', [14,15], 'o023'],
    ['بيض مسلوق زبدة', [14,15], 'o025'], ['بيض مسلوق', [15,16], 'o027'],
    ['أومليت بشطرمة دبل', [30,31], 'o029'], ['أومليت فلفل', [17,18], 'o031'],
    ['أومليت كبري', [20,21]]
  ]],
  ['mixed', 'سايب', [], [
    ['قرص طعمية صغيرة', 1, 'mv001'], ['قرص طعمية كيري', 10, 'mv003'],
    ['قرص طعمية محشية', 5, 'mv004'], ['قرص عجة بلدي', [20,35], ['mv005','mv006'], ['صغير','كبير']],
    ['قرص عجة فرنساوي', 5, 'mv007'], ['بيضة مسلوقة', 8, 'mv008'], ['بيضة مدحرجة', 10, 'mv009'],
    ['عيش شامي', 1.25, 'mv010'], ['طبق جبنة مقلية', 20, 'mv011'], ['قرص عين كتكوت', 15, 'mv012'],
    ['باكت شيبسي', 10, 'mv014'], ['باكت بطاطس', 10, 'mv013'], ['طبق أومليت سادة', 15, 'mv015'],
    ['طبق أومليت أباتشي', 45, 'mv016'], ['طبق أومليت بسطرمة', 30, 'mv017'],
    ['طبق أومليت ميكس جبن', 35, 'mv018'], ['قرص طعمية بسطرمة', 15]
  ]],
  ['sides', 'العلب والإضافات الجانبية', [], [
    ['طبق طرشي مشكل', 10, 'e066'], ['علبة طحينة', 10, 'e067'], ['علبة زيتون', 15, 'e068'],
    ['علبة خيار مخلل', 10, 'e069'], ['جرجير', 2, 'e070'], ['علبة باذنجان', 10, 'e061'],
    ['علبة ليمون', 10, 'e062'], ['علبة مخلل', 10, 'e063'], ['علبة بطاطس مخللة', 10, 'e064'],
    ['طبق طماطم مخللة', 10, 'e065'], ['طبق طماطم طرنشان', 10]
  ]],
  ['extras', 'الإضافات', [], [
    ['شيدر', 10, 'ad001'], ['رومي', 10, 'ad002'], ['موتزاريلا', 10, 'ad003'],
    ['سويسيس', 15, 'ad004'], ['سجق', 15, 'ad005']
  ]],
  ['eastern', 'سندوتشات شرقي', bread, [
    ['شكشوكة', [13,14], 'sh001'], ['مسقعة', [12,13], 'sh003'],
    ['بابا غنوج', [12,13], 'sh005'], ['مسقعة سجق', [17,20], 'sh007'],
    ['ديناميت', [25,30], 'sh009'], ['عجة بلدي', [20,22], 'sh011'], ['عجة فرنساوي', [15,17], 'sh013']
  ]],
  ['cheese', 'سندوتشات الجبن', bread, [
    ['جبنة قريش بيض', [17,20], 'sr001'], ['جبنة قديمة بيض', [17,20], 'sr003'],
    ['جبنة مقلية', [25,27], 'j007'], ['جبنة قريش بالبيض', [17,20]],
    ['جبنة مقلية بالبطاطس', [30,32], 'j009'], ['جبنة قريش رومي', [17,20], 'sr005'],
    ['جبنة قريش شيدر', [17,20], 'sr007'], ['جبنة قديمة موتزاريلا', [17,20], 'sr015'],
    ['جبنة جامبو', [35,38], 'j011'], ['جبنة فيتا', [15,17], [null,'j006']],
    ['جبنة قريش', [12,15]], ['جبنة قديمة', [12,15]]
  ]]
];

function menuProducts() {
  const products = [];
  for (const [key, category, defaultLabels, rows] of menu) {
    rows.forEach(([name, prices, legacy, customLabels], rowIndex) => {
      const values = Array.isArray(prices) ? prices : [prices];
      const labels = customLabels || defaultLabels;
      values.forEach((price, index) => {
        const label = Array.isArray(prices) ? labels[index] : '';
        let legacyId = Array.isArray(legacy) ? legacy[index] : legacy;
        if (typeof legacy === 'string' && Array.isArray(prices)) {
          const match = legacy.match(/^(.*?)(\d+)$/);
          legacyId = match ? match[1] + String(Number(match[2]) + index).padStart(match[2].length, '0') : null;
        }
        const fullName = label ? `${name} ${label}` : name;
        products.push({
          id: `menu-${key}-${String(rowIndex + 1).padStart(2, '0')}-${index + 1}`,
          name: formatCatalogProductName(fullName, category), category, price, legacyId: legacyId || null
        });
      });
    });
  }
  return products;
}

function menuTextKey(value) {
  return String(value || '').trim().toLowerCase().replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ');
}

const RETIRED_CATEGORY_MOVES = new Map([
  [menuTextKey('منوعات'), 'سايب']
]);

// Moves every product out of retired sections (currently "منوعات" -> "سايب")
// and removes the retired section itself. Safe to call on every startup.
function migrateRetiredCategories(catalog) {
  if (!catalog || typeof catalog !== 'object') return false;
  let changed = false;
  if (Array.isArray(catalog.products)) {
    for (const product of catalog.products) {
      if (!product) continue;
      const target = RETIRED_CATEGORY_MOVES.get(menuTextKey(product.category));
      if (target && product.category !== target) {
        product.category = target;
        changed = true;
      }
    }
  }
  if (Array.isArray(catalog.categories)) {
    const nextCategories = [];
    const seen = new Set();
    let categoriesChanged = false;
    for (const category of catalog.categories) {
      const key = menuTextKey(category);
      if (RETIRED_CATEGORY_MOVES.has(key)) {
        categoriesChanged = true;
        continue;
      }
      nextCategories.push(category);
      seen.add(category);
    }
    for (const target of RETIRED_CATEGORY_MOVES.values()) {
      if (!seen.has(target)) {
        nextCategories.push(target);
        categoriesChanged = true;
      }
    }
    if (categoriesChanged) {
      catalog.categories = nextCategories;
      changed = true;
    }
  }
  return changed;
}

function applyMenuCatalog(catalog, legacyProducts) {
  let changed = false;
  if (migrateRetiredCategories(catalog)) changed = true;
  const oldById = new Map((legacyProducts || []).map(p => [String(p.id), {...p}]));
  const byId = new Map(catalog.products.map(p => [String(p.id), p]));
  const entries = menuProducts();
  const categories = menu.map(([, category]) => category);
  const orderedCategories = [...categories, ...catalog.categories.filter(category => !categories.includes(category))];
  if (JSON.stringify(orderedCategories) !== JSON.stringify(catalog.categories)) {
    catalog.categories = orderedCategories;
    changed = true;
  }
  const nameKey = (name, category) => {
    let key = menuTextKey(name).replace(/^س\s*\/\s*/, '');
    if (isBoxCategory(category)) {
      key = key.replace(/^(علبه|طبق) /, '');
    }
    if (isSandwichCategory(category)) key = key.replace(/^س\s*\/\s*/, '');
    return key;
  };
  const stripSandwichPrefix = value => String(value || '').trim().replace(/^س\s*\/\s*/, '').trim();
  const findSyrianRename = name => V1_SYRIAN_RENAMES.get(name) || V1_SYRIAN_RENAMES.get(stripSandwichPrefix(name));
  for (const entry of entries) {
    const original = entry.legacyId && oldById.get(entry.legacyId);
    const candidate = entry.legacyId && byId.get(entry.legacyId);
    const syrianRename = entry.category === 'القسم السوري' && candidate
      ? findSyrianRename(candidate.name)
      : null;
    const sameName = candidate && (
      nameKey(candidate.name, candidate.category) === nameKey(entry.name, entry.category) ||
      (original && nameKey(candidate.name, candidate.category) === nameKey(original.name, original.category)) ||
      (syrianRename && nameKey(syrianRename.name, entry.category) === nameKey(entry.name, entry.category))
    );
    const sameCategory = candidate && original && (menuTextKey(candidate.category) === menuTextKey(original.category) ||
      menuTextKey(candidate.category) === menuTextKey(entry.category) ||
      (candidate.category === 'الشرقي' && original.category === 'سندوتشات الجبن') ||
      (candidate.category === 'كبدة وسجق' && original.category === 'كبدة وسجق'));
    if (candidate && sameName && sameCategory) {
      if (candidate.name !== entry.name) { candidate.name = entry.name; changed = true; }
      if (candidate.category !== entry.category) { candidate.category = entry.category; changed = true; }
      // Update only an unchanged default price. Preserve prices edited by the cashier.
      if (((original && Number(candidate.price) === Number(original.price)) ||
           (syrianRename && Number(candidate.price) === syrianRename.oldPrice)) &&
          Number(candidate.price) !== entry.price) {
        candidate.price = entry.price; changed = true;
      }
      if (candidate.active === false) { candidate.active = true; changed = true; }
      continue;
    }
    const existing = catalog.products.find(p => menuTextKey(p.category) === menuTextKey(entry.category) &&
      (nameKey(p.name, p.category) === nameKey(entry.name, entry.category) ||
       (entry.category === 'القسم السوري' && Boolean(findSyrianRename(p.name)) &&
        nameKey(findSyrianRename(p.name).name, entry.category) === nameKey(entry.name, entry.category))));
    if (existing) {
      const renameInfo = existing.category === 'القسم السوري' ? findSyrianRename(existing.name) : null;
      if (existing.name !== entry.name) {
        existing.name = entry.name; changed = true;
      }
      if (renameInfo && Number(existing.price) === renameInfo.oldPrice && Number(existing.price) !== entry.price) {
        existing.price = entry.price; changed = true;
      }
      const baseEntryName = String(entry.name || '').replace(/^س\s*\/\s*/, '').trim();
      const v1PotatoPrice = entry.category === 'سندوتشات البطاطس' ? V1_POTATO_DEFAULTS.get(baseEntryName) : undefined;
      if (v1PotatoPrice !== undefined && Number(existing.price) === v1PotatoPrice && Number(existing.price) !== entry.price) {
        existing.price = entry.price; changed = true;
      }
      if (existing.active === false) { existing.active = true; changed = true; }
      continue;
    }
    let id = entry.legacyId && !byId.has(entry.legacyId) ? entry.legacyId : entry.id;
    if (byId.has(id)) continue;
    const product = {id, name: entry.name, category: entry.category, price: entry.price, active: true};
    catalog.products.push(product);
    byId.set(id, product);
    changed = true;
  }
  return changed;
}

module.exports = {
  MENU_VERSION,
  menu,
  menuProducts,
  applyMenuCatalog,
  isSandwichCategory,
  isBoxCategory,
  normalizeSandwichName,
  normalizeBoxName,
  formatCatalogProductName,
  migrateRetiredCategories
};
