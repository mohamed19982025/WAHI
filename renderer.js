let data, mode='takeaway', activeCategory='', cart=[], editingProductId=null;
let selectedCartItemId = null;
let keypadBuffer = '';
const ADMIN_PIN = "119627";
let adminUnlocked = false;
let shiftsArchive = [];
let deliveryTimerInterval = null;
let selectedDeliveryCourierName = '';
let deliveryPageTab = 'pending';
let clockInterval = null;
let customerSearchIndex = [];
const autocompleteTimers = new Map();
let inputRecoveryInstalled = false;
let catalogInteractionsInstalled = false;
let currentCatalogItems = [];
let draggedCatalogTile = null;
let catalogDropCommitted = false;
let suppressCatalogClickUntil = 0;
let arrivalTimeOptionsHtml = null;
let orderEditScreenSnapshot = null;
const DEFAULT_SECURITY_SETTINGS = Object.freeze({
  startupPin: '3',
  adminPin: ADMIN_PIN,
  cashDrawerPin: '6900470'
});
const SECURITY_PASSWORD_DEFINITIONS = Object.freeze([
  {
    key: 'startupPin',
    title: 'كلمة سر فتح النظام (الدخول)',
    description: 'تُطلب عند تشغيل البرنامج أو تسجيل الدخول إلى شاشة الكاشير لفتح النظام.'
  },
  {
    key: 'adminPin',
    title: 'كلمة سر الإدارة',
    description: 'تُطلب لفتح إدارة الوردية والأرشيف وإجراءات المدير المحمية.'
  },
  {
    key: 'cashDrawerPin',
    title: 'كلمة سر درج الكاش وإجمالي المبيعات',
    description: 'تُطلب في كشف الكاشير لإظهار إجمالي المبيعات والمبلغ المتوقع في درج الكاش.'
  }
]);
let securitySettings = { ...DEFAULT_SECURITY_SETTINGS };

function normalizeSecurityPin(value){
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  const easternDigits = '۰۱۲۳۴۵۶۷۸۹';
  return String(value ?? '')
    .trim()
    .replace(/[٠-٩]/g, digit => String(arabicDigits.indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String(easternDigits.indexOf(digit)));
}

function isValidSecurityPin(value){
  return /^\d{1,10}$/.test(normalizeSecurityPin(value));
}

function applySecuritySettingsSnapshot(source){
  if (!source || typeof source !== 'object') return;
  for (const field of SECURITY_PASSWORD_DEFINITIONS) {
    if (isValidSecurityPin(source[field.key])) {
      securitySettings[field.key] = normalizeSecurityPin(source[field.key]);
    }
  }
}

function pinMatchesSecuritySetting(value, key){
  const expected = normalizeSecurityPin(securitySettings[key] || DEFAULT_SECURITY_SETTINGS[key] || '');
  return Boolean(expected) && normalizeSecurityPin(value) === expected;
}

function isValidAdminPin(value){
  return pinMatchesSecuritySetting(value, 'adminPin');
}

function isValidCashDrawerPin(value){
  return pinMatchesSecuritySetting(value, 'cashDrawerPin');
}

const $ = id => document.getElementById(id);
const money = n => `${Number(n||0).toLocaleString('en-US',{maximumFractionDigits:2})} ${esc(data?.settings?.currency || 'ج.م')}`;
const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const EMPTY_CART_HTML = '<div class="empty cart-empty-state"><span aria-hidden="true">🛒</span><b>حدد صنفًا من القائمة لبدء الطلب</b></div>';
function setStatus(msg,type=''){ $('status').textContent=msg; $('status').className='status '+type; }

const CASH_PAYMENT = 'نقدي';
const VODAFONE_PAYMENT = 'فودافون كاش';
const LEGACY_PAYMENT_OPTION = '__legacy_payment__';
const DEFAULT_CART_NOTE_SUGGESTIONS = [
  'سلطة بس',
  'سلطة وطحينة',
  'سلطة زيادة',
  'بدون سلطة',
  'طحينة بس',
  'طحينة كتير',
  'طحينة زيادة',
  'بدون طحينة',
  'بدون بصل',
  'بصل زيادة',
  'بدون شطة',
  'شطة كتير',
  'بدون مخلل',
  'مخلل زيادة',
  'بدون كاتشب',
  'بدون مايونيز'
];

function normalizePaymentMethod(method){
  const value = String(method || CASH_PAYMENT).trim();
  if (value === 'محفظة إلكترونية' || value === VODAFONE_PAYMENT) return VODAFONE_PAYMENT;
  return value || CASH_PAYMENT;
}

function paymentMethodGroup(method){
  const value = normalizePaymentMethod(method);
  if (value === CASH_PAYMENT) return 'cash';
  if (value === VODAFONE_PAYMENT) return 'vodafone';
  return 'legacy';
}

function paymentMethodLabel(method){
  const group = paymentMethodGroup(method);
  if (group === 'cash') return CASH_PAYMENT;
  if (group === 'vodafone') return VODAFONE_PAYMENT;
  return 'طريقة دفع سابقة';
}

function paymentOptionsHtml(method){
  const isCash = paymentMethodGroup(method) === 'cash';
  const isVodafone = paymentMethodGroup(method) === 'vodafone';
  const legacyOption = paymentMethodGroup(method) === 'legacy'
    ? `<option value="${LEGACY_PAYMENT_OPTION}" selected disabled>طريقة دفع سابقة (محفوظة كما سُجلت)</option>`
    : '';
  return `${legacyOption}
    <option value="${CASH_PAYMENT}" ${isCash ? 'selected' : ''}>${CASH_PAYMENT}</option>
    <option value="${VODAFONE_PAYMENT}" ${isVodafone ? 'selected' : ''}>${VODAFONE_PAYMENT}</option>`;
}

function paymentTotal(orders, group){
  return (orders || []).reduce((sum, order) =>
    paymentMethodGroup(order.paymentMethod) === group ? sum + Number(order.total || 0) : sum, 0);
}

function archivedPaymentTotal(shift, group){
  if (Array.isArray(shift.orders)) {
    return paymentTotal(shift.orders.filter(order => order.status !== 'ملغي'), group);
  }
  if (group === 'cash') return Number(shift.cashTotal || 0);
  if (group === 'vodafone') return Number(shift.walletTotal || 0);
  if (Number.isFinite(Number(shift.legacyPaymentTotal))) return Number(shift.legacyPaymentTotal);
  return Number(shift.cardTotal || 0) + Number(shift.creditTotal || 0);
}

function archivedLegacyPaymentTotal(shift){
  return archivedPaymentTotal(shift, 'legacy');
}

function syncOfferPrices(products = data?.products || []){
  const productsById = new Map(products.map(product => [String(product.id), product]));
  let changed = false;
  products.forEach(offer => {
    if (!Array.isArray(offer.offerComponents) || !offer.offerComponents.length) return;
    let total = 0;
    for (const componentLine of offer.offerComponents) {
      const component = productsById.get(String(componentLine.id));
      const componentPrice = Number(component?.price);
      if (!component || !Number.isFinite(componentPrice) || componentPrice < 0) return;
      total += componentPrice * Math.max(1, Number(componentLine.qty) || 1);
    }
    total = Math.round((total + Number.EPSILON) * 100) / 100;
    if (Number(offer.price) !== total) {
      offer.price = total;
      changed = true;
    }
  });
  return changed;
}

function keepOrdersNotArchived(orders, archives){
  const archivedOrderIds = new Set((archives || []).flatMap(shift =>
    Array.isArray(shift.orders) ? shift.orders.map(order => String(order.id || '')).filter(Boolean) : []
  ));
  return (orders || []).filter(order => {
    const stillNeedsDelivery = order.mode === 'delivery' && order.status !== 'ملغي' && !order.deliveryCollectedAt;
    return stillNeedsDelivery || !archivedOrderIds.has(String(order.id || ''));
  });
}

function recoverCurrentShiftAfterPartialClose(currentData, archives, recoveredAt = new Date()) {
  const currentShift = currentData && currentData.currentShift;
  if (!currentShift || !currentShift.id) return false;
  const isAlreadyArchived = (archives || []).some(shift =>
    String(shift && shift.id || '') === String(currentShift.id)
  );
  if (!isAlreadyArchived) return false;

  currentData.currentShift = {
    id: `shift_${recoveredAt.getTime()}_${Math.random().toString(36).slice(2, 7)}`,
    startTime: recoveredAt.toISOString(),
    orderCount: 0,
    nextOrderNumber: 1,
    nextTakeawayOrderNumber: 1,
    nextDeliveryOrderNumber: 1,
    expenses: []
  };
  if (!currentData.settings || typeof currentData.settings !== 'object' || Array.isArray(currentData.settings)) {
    currentData.settings = {};
  }
  currentData.settings.nextOrderNumber = 1;
  currentData.settings.nextTakeawayOrderNumber = 1;
  currentData.settings.nextDeliveryOrderNumber = 1;
  return true;
}

/* ════════════════════════════════════════════
   INIT
════════════════════════════════════════════ */
async function init(){
  try {
    data = await window.posAPI.loadData();
    if (window.posAPI && typeof window.posAPI.getSecuritySettings === 'function') {
      try {
        applySecuritySettingsSnapshot(await window.posAPI.getSecuritySettings());
      } catch (_) {}
    }
    const offerPricesChanged = syncOfferPrices();
    activeCategory = data.categories[0] || '';
    if (!Array.isArray(data.customers)) data.customers = [];
    rebuildCustomerSearchIndex();
    // Keep order numbering tied to the active shift, not to the lifetime of the database.
    if (!data.settings || typeof data.settings !== 'object') data.settings = {};
    let shiftStateChanged = false;
    const savedNoteSuggestions = Array.isArray(data.settings.cartNoteSuggestions)
      ? data.settings.cartNoteSuggestions
      : [];
    const defaultNoteKeys = new Set(DEFAULT_CART_NOTE_SUGGESTIONS.map(normalizeArabic));
    const uniqueCustomNoteSuggestions = [];
    const seenNoteKeys = new Set(defaultNoteKeys);
    savedNoteSuggestions.forEach(value => {
      const note = String(value || '').trim();
      const key = normalizeArabic(note);
      if (!note || !key || seenNoteKeys.has(key)) return;
      seenNoteKeys.add(key);
      uniqueCustomNoteSuggestions.push(note);
    });
    const normalizedNoteSuggestions = [
      ...DEFAULT_CART_NOTE_SUGGESTIONS,
      ...uniqueCustomNoteSuggestions.slice(-150)
    ];
    if (JSON.stringify(savedNoteSuggestions) !== JSON.stringify(normalizedNoteSuggestions)) {
      data.settings.cartNoteSuggestions = normalizedNoteSuggestions;
      shiftStateChanged = true;
    }
    if (!data.currentShift || !data.currentShift.id) {
      data.currentShift = {
        id: 'shift_' + Date.now(),
        startTime: new Date().toISOString(),
        orderCount: 0,
        nextOrderNumber: 1,
        expenses: []
      };
      data.settings.nextOrderNumber = 1;
      shiftStateChanged = true;
    } else if (!Number.isFinite(Number(data.currentShift.nextOrderNumber)) || Number(data.currentShift.nextOrderNumber) < 1) {
      // Backward compatibility: if the previous version closed a shift but did not reset
      // the global counter, an empty shift must still start at order 1.
      const activeShiftHasOrders = (data.orders || []).some(o =>
        o.shiftId
          ? o.shiftId === data.currentShift.id
          : Boolean(o.timestamp && data.currentShift.startTime &&
              new Date(o.timestamp).getTime() >= new Date(data.currentShift.startTime).getTime())
      );
      const legacyNext = Number(data.settings.nextOrderNumber) || 1;
      data.currentShift.nextOrderNumber = (!activeShiftHasOrders && !(Number(data.currentShift.orderCount) > 0))
        ? 1
        : Math.max(1, Math.floor(legacyNext));
      data.settings.nextOrderNumber = data.currentShift.nextOrderNumber;
      shiftStateChanged = true;
    } else {
      data.currentShift.nextOrderNumber = Math.max(1, Math.floor(Number(data.currentShift.nextOrderNumber)));
      data.settings.nextOrderNumber = data.currentShift.nextOrderNumber;
    }
    if (!Array.isArray(data.currentShift.expenses)) {
      data.currentShift.expenses = [];
      shiftStateChanged = true;
    }
    // Load archived shifts from the application's local data folder.
    try {
      shiftsArchive = (await window.posAPI.loadShifts()) || [];
    } catch(e) {
      throw new Error(`تعذر تحميل أرشيف الورديات: ${e.message || String(e)}`);
    }
    if (recoverCurrentShiftAfterPartialClose(data, shiftsArchive)) shiftStateChanged = true;
    const retainedOrders = keepOrdersNotArchived(data.orders, shiftsArchive);
    const archivedOrderCopiesRemoved = retainedOrders.length !== (data.orders || []).length;
    if (archivedOrderCopiesRemoved) data.orders = retainedOrders;
    if (shiftStateChanged || offerPricesChanged || archivedOrderCopiesRemoved) await persist();

    $('deliveryFeeInput').value = String(Math.max(0, Number(data.settings.deliveryFee ?? 10) || 0));
    $('deliveryFeeInput').oninput = scheduleProductsRender;
    bindTime12Pickers(document);
    installCatalogInteractions();
    renderCategories();
    renderProducts();
    renderCart();
    bindMainCartControls();
    updateMode();
    $('deliveryOrdersBtn').onclick = () => {
      deliveryPageTab = 'pending';
      showDeliveryOrdersPage();
    };
    $('expensesBtn').onclick = showExpensesPage;
    updateClock();
    if (clockInterval) clearInterval(clockInterval);
    clockInterval = setInterval(updateClock, 30000);
    initCustomerAutocomplete();
    installInputInteractionRecovery();
    startAutoSaveLoop();
    if (data.pendingNewShiftSplash) {
      delete data.pendingNewShiftSplash;
      await persist();
      showNewShiftSplash();
    }
  } catch(e){
    setStatus('فشل حفظ بيانات العميل: '+e.message, 'error');
  }
}
function updateClock(){ $('clock').textContent = new Date().toLocaleString('ar-EG',{dateStyle:'short',timeStyle:'short'}); }
async function persist(){ try{ await window.posAPI.saveData(data); return true; }catch(e){setStatus('تعذر حفظ البيانات: '+e.message,'error');return false;} }

function showNewShiftSplash(){
  const splash = $('newShiftSplash');
  if (!splash) return;
  splash.classList.remove('hidden');
  splash.style.display = 'flex';
  setTimeout(() => {
    splash.classList.add('hidden');
    splash.style.display = 'none';
  }, 3200);
}

function startAutoSaveLoop(){
  if (autoSaveInterval) clearInterval(autoSaveInterval);
  autoSaveInterval = setInterval(async () => {
    if (autoSaveInFlight || !data) return;
    autoSaveInFlight = true;
    try {
      await window.posAPI.saveData(data);
    } catch (_) {
      // Silent background save; manual actions still surface save errors.
    } finally {
      autoSaveInFlight = false;
    }
  }, 5000);
}

/* ════════════════════════════════════════════
   ARABIC TEXT NORMALIZATION HELPER
════════════════════════════════════════════ */
function normalizeArabic(str){
  if(!str) return '';
  return String(str)
    .trim()
    .toLowerCase()
    // Treat Arabic/Persian numerals like their Latin equivalents so a
    // customer can search a saved phone number in either keyboard layout.
    .replace(/[٠-٩]/g, ch => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, ch => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/[أإآ]/g, 'ا')
    .replace(/[ة]/g, 'ه')
    .replace(/[ى]/g, 'ي')
    .replace(/[ًٌٍَُِّْـ]/g, '');
}

function rebuildCustomerSearchIndex(){
  customerSearchIndex = (data && Array.isArray(data.customers) ? data.customers : []).map(customer => ({
    customer,
    name: normalizeArabic(customer.name || ''),
    phone: normalizeArabic(customer.phone || ''),
    address: normalizeArabic(customer.address || '')
  }));
}

/* ════════════════════════════════════════════
   CATEGORIES & PRODUCTS (Smart Search)
════════════════════════════════════════════ */
function renderCategories(){
  const activeProductCategories = new Set((data.products || [])
    .filter(product => product.active !== false).map(product => product.category).filter(Boolean));
  const cats = [...(data.categories || []), ...activeProductCategories]
    .filter(category => activeProductCategories.has(category));
  // Filter out duplicate categories and ensure 'سايب' is always available
  const uniqueCats = [];
  const seen = new Set();
  for (const c of cats) {
    const norm = normalizeArabic(c).trim();
    if (!seen.has(norm)) {
      seen.add(norm);
      uniqueCats.push(c);
    }
  }
  if (!uniqueCats.includes(activeCategory)) activeCategory = uniqueCats[0] || '';
  $('categories').innerHTML = uniqueCats.map(c =>
    `<button class="category ${activeCategory===c?'active':''}" data-cat="${esc(c)}">${esc(c)}</button>`
  ).join('');
}

function catalogItemKey(item){
  return item.isGroup ? `group:${item.key}` : `product:${String(item.product.id)}`;
}

function catalogTileTone(item){
  const key = catalogItemKey(item);
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) {
    hash = ((hash << 5) - hash) + key.charCodeAt(index);
    hash |= 0;
  }
  const tones = ['blue', 'coral', 'violet', 'emerald', 'teal', 'indigo', 'pink', 'amber'];
  return `pos-tile-${tones[Math.abs(hash) % tones.length]}`;
}

function installCatalogInteractions(){
  if (catalogInteractionsInstalled) return;
  catalogInteractionsInstalled = true;

  $('categories').addEventListener('click', event => {
    const button = event.target.closest('.category');
    if (!button) return;
    activeCategory = button.dataset.cat;
    if ($('search') && $('search').value.trim()) $('search').value = '';
    renderCategories();
    renderProducts();
  });

  let dragArmedCatalogTile = null;
  const productsRoot = $('products');
  productsRoot.addEventListener('click', event => {
    if (Date.now() < suppressCatalogClickUntil) return;
    const tile = event.target.closest('.catalog-tile');
    if (!tile || !productsRoot.contains(tile)) return;
    if (tile.dataset.groupKey) {
      const group = currentCatalogItems.find(item => item.isGroup && item.key === tile.dataset.groupKey);
      if (group) openVariantModal(group);
    } else if (tile.dataset.id) {
      addToCart(tile.dataset.id);
    }
  });

  productsRoot.addEventListener('pointerdown', event => {
    const grip = event.target.closest('.catalog-drag-grip');
    const tile = event.target.closest('.catalog-tile');
    dragArmedCatalogTile = (grip && tile && productsRoot.contains(tile)) ? tile : null;
  });

  productsRoot.addEventListener('dragstart', event => {
    const tile = event.target.closest('.catalog-tile');
    if (!tile || tile.draggable !== true) return;
    const fromGrip = Boolean(event.target.closest('.catalog-drag-grip'));
    const isArmed = dragArmedCatalogTile === tile;
    if (!fromGrip && !isArmed) {
      event.preventDefault();
      return;
    }
    draggedCatalogTile = tile;
    catalogDropCommitted = false;
    tile.classList.add('is-dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', tile.dataset.catalogKey || 'catalog-item');
  });

  productsRoot.addEventListener('dragover', event => {
    if (!draggedCatalogTile) return;
    const target = event.target.closest('.catalog-tile');
    if (!target || target === draggedCatalogTile || !productsRoot.contains(target)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    productsRoot.querySelector('.catalog-tile.is-drag-over')?.classList.remove('is-drag-over');
    target.classList.add('is-drag-over');
    const rect = target.getBoundingClientRect();
    const horizontal = Math.abs(event.clientX - (rect.left + rect.width / 2)) > Math.abs(event.clientY - (rect.top + rect.height / 2));
    const insertAfter = horizontal ? event.clientX < rect.left + rect.width / 2 : event.clientY > rect.top + rect.height / 2;
    productsRoot.insertBefore(draggedCatalogTile, insertAfter ? target.nextSibling : target);
  });

  productsRoot.addEventListener('drop', event => {
    if (!draggedCatalogTile) return;
    event.preventDefault();
    catalogDropCommitted = true;
    productsRoot.querySelectorAll('.catalog-tile.is-drag-over').forEach(tile => tile.classList.remove('is-drag-over'));
    saveCatalogTileOrder();
  });

  productsRoot.addEventListener('dragend', () => {
    const committed = catalogDropCommitted;
    draggedCatalogTile?.classList.remove('is-dragging');
    productsRoot.querySelectorAll('.catalog-tile.is-drag-over').forEach(tile => tile.classList.remove('is-drag-over'));
    draggedCatalogTile = null;
    dragArmedCatalogTile = null;
    catalogDropCommitted = false;
    if (committed) suppressCatalogClickUntil = Date.now() + 400;
    if (!committed) renderProducts();
  });
}

async function saveCatalogTileOrder(){
  const itemsByKey = new Map(currentCatalogItems.map(item => [catalogItemKey(item), item]));
  const orderedKeys = [...$('products').querySelectorAll('.catalog-tile')].map(tile => tile.dataset.catalogKey);
  const orderedProducts = orderedKeys.flatMap(key => {
    const item = itemsByKey.get(key);
    return !item ? [] : item.isGroup
      ? item.variants.map(variant => variant.originalProduct)
      : [item.product];
  });
  if (orderedProducts.length < 2) return;

  const previousOrder = new Map(orderedProducts.map(product => [product.id, product.sortOrder]));
  orderedProducts.forEach((product, index) => { product.sortOrder = index; });
  if (!await persist()) {
    orderedProducts.forEach(product => {
      const oldOrder = previousOrder.get(product.id);
      if (oldOrder === undefined) delete product.sortOrder;
      else product.sortOrder = oldOrder;
    });
    renderProducts();
    return;
  }
  renderProducts();
  setStatus('تم حفظ ترتيب الأصناف في هذا القسم', 'ok');
}

/* ════════════════════════════════════════════
   PRODUCT VARIANT EXTRACTION & DYNAMIC GROUPING
   (Groups suffixes: شامي / بلدي / فينو / صغير / وسط / كبير into single tiles)
════════════════════════════════════════════ */
const VARIANT_SUFFIX_REGEX = /\s+(شامي|بلدي|فينو|صغير|وسط|كبير)$/;

let currentVariantGroup = null;
if ($('variantModal')) {
  $('variantModal').style.display = 'none';
  $('variantModal').classList.add('hidden');
  $('variantModal').setAttribute('aria-hidden', 'true');
}

function isLooseBreadProduct(product){
  const name = normalizeArabic((product && product.name) ? product.name : product);
  const normalized = normalizeArabic('عيش');
  return name.startsWith(normalized);
}

function getProductVariantInfo(name) {
  const match = String(name || '').match(VARIANT_SUFFIX_REGEX);
  if (!match) {
    return { hasVariant: false, baseName: String(name || '').trim(), label: '' };
  }
  const label = match[1];
  const baseName = String(name || '').replace(VARIANT_SUFFIX_REGEX, '').trim();
  return { hasVariant: true, baseName, label };
}

function getCatalogItems() {
  const categoryOrder = new Map((data.categories || []).map((category, index) => [category, index]));
  const sourceOrder = new Map();
  const activeProducts = (data.products || [])
    .filter(p => p.active !== false)
    .map((product, index) => { sourceOrder.set(product, index); return product; })
    .sort((a, b) => {
      const categoryDelta = (categoryOrder.get(a.category) ?? Number.MAX_SAFE_INTEGER) -
        (categoryOrder.get(b.category) ?? Number.MAX_SAFE_INTEGER);
      if (categoryDelta) return categoryDelta;
      const aOrder = Number.isFinite(Number(a.sortOrder)) ? Number(a.sortOrder) : sourceOrder.get(a);
      const bOrder = Number.isFinite(Number(b.sortOrder)) ? Number(b.sortOrder) : sourceOrder.get(b);
      return aOrder - bOrder || sourceOrder.get(a) - sourceOrder.get(b);
    });
  const groupsMap = new Map();
  const orderedEntries = [];

  for (const p of activeProducts) {
    const searchName = normalizeArabic(p.name);
    const isBread = isLooseBreadProduct(p);
    const vInfo = isBread ? {hasVariant: false} : getProductVariantInfo(p.name);
    if (vInfo.hasVariant) {
      const key = `${p.category}:::${vInfo.baseName}`;
      if (!groupsMap.has(key)) {
        const groupObj = {
          isGroup: true,
          key: key,
          baseName: vInfo.baseName,
          category: p.category,
          variants: [],
          firstProduct: p
        };
        groupsMap.set(key, groupObj);
        orderedEntries.push(groupObj);
      }
      groupsMap.get(key).variants.push({
        id: p.id,
        label: vInfo.label,
        price: Number(p.price),
        originalProduct: p
      });
    } else {
      // Single products without variants go directly as non-group entries
      orderedEntries.push({
        isGroup: false,
        isBread: isBread === true,
        product: p
      });
    }
  }

  // If a group only ended up with 1 variant in its category, treat it as a single product
  // so no redundant popup is shown when clicking
  return orderedEntries.map(item => {
    if (item.isGroup) {
      if (item.variants.length === 1) {
        const p = item.variants[0].originalProduct;
        return {
          isGroup: false,
          isBread: isLooseBreadProduct(p),
          product: p
        };
      }
      const prices = item.variants.map(v => v.price);
      item.minPrice = Math.min(...prices);
      item.maxPrice = Math.max(...prices);
      item.variantSummary = item.variants.map(v => v.label).join(' / ');
      return item;
    }
    return item;
  });
}

function scheduleProductsRender(){
  if (scheduleProductsRender._pending) return;
  scheduleProductsRender._pending = true;
  requestAnimationFrame(() => {
    scheduleProductsRender._pending = false;
    renderProducts();
  });
}

function renderProducts(){
  const rawQ = $('search') ? $('search').value : '';
  const q = normalizeArabic(rawQ);
  const catalogItems = currentCatalogItems = getCatalogItems();

  const list = catalogItems.filter(item => {
    if (q) {
      if (item.isGroup) {
        const baseNorm = normalizeArabic(item.baseName);
        const catNorm = normalizeArabic(item.category);
        if (baseNorm.includes(q) || catNorm.includes(q)) return true;
        return item.variants.some(v =>
          normalizeArabic(v.label).includes(q) ||
          normalizeArabic(v.originalProduct.name).includes(q)
        );
      } else {
        const pNameNorm = normalizeArabic(item.product.name);
        const pCatNorm = normalizeArabic(item.product.category);
        return pNameNorm.includes(q) || pCatNorm.includes(q);
      }
    }
    const itemCat = item.isGroup ? item.category : item.product.category;
    return normalizeArabic(itemCat) === normalizeArabic(activeCategory);
  });

  // Highlight search matches in the product names
  function highlightSearch(text, query) {
    if (!query) return esc(text);
    const escaped = text.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const regex = new RegExp(`(${escaped.replace(/[.*+?^${}()|[\]\\]/g, '\\\\$&')})`, 'gi');
    return escaped.replace(regex, '<mark>$1</mark>');
  }

  $('products').innerHTML = list.map(item => {
    if (item.isGroup) {
      const priceText = item.minPrice === item.maxPrice
        ? money(item.minPrice)
        : `${money(item.minPrice)} - ${money(item.maxPrice)}`;
      const colorTone = catalogTileTone(item);

      return `
        <button class="product product-group ${colorTone} catalog-tile" draggable="${q ? 'false' : 'true'}" data-catalog-key="${esc(catalogItemKey(item))}" data-group-key="${esc(item.key)}" title="${esc(item.baseName)} (اضغط لاختيار النوع)${q ? '' : ' • اسحب لترتيب الصنف'}">
          <span class="catalog-drag-grip" aria-hidden="true">⠿</span>
          <div class="product-badge-wrap">
            <span class="variant-pill-tag">${esc(item.variantSummary)}</span>
          </div>
          <span class="product-name">${highlightSearch(item.baseName, q)}</span>
          <span class="product-bottom">
            <span class="price">${priceText}</span>
          </span>
        </button>
      `;
    } else {
      const p = item.product;
      const isBread = isLooseBreadProduct(p);
      const colorBand = isBread ? 'pos-tile-bread' : 'pos-tile-default'; // data-bread-tile="true"
      const colorTone = isBread ? '' : catalogTileTone(item);
      return `
        <button class="product catalog-tile ${colorBand} ${colorTone}" draggable="${q ? 'false' : 'true'}" data-catalog-key="${esc(catalogItemKey(item))}" data-id="${esc(p.id)}" data-bread-tile="${isBread ? 'true' : 'false'}" title="${esc(p.name)}${q ? '' : ' • اسحب لترتيب الصنف'}">
          <span class="catalog-drag-grip" aria-hidden="true">⠿</span>
          <span class="product-name">${highlightSearch(p.name, q)}</span>
          <span class="product-bottom">
            <span class="price">${Number(p.price)===0?'حسب الطلب':money(p.price)}</span>
          </span>
        </button>
      `;
    }
  }).join('') || `<div class="empty">لا توجد أصناف مطابقة</div>`;
  const reorderHint = $('catalogReorderHint');
  if (reorderHint) reorderHint.classList.toggle('hidden', Boolean(q));
}

/* ════════════════════════════════════════════
   VARIANT MODAL LOGIC & KEYBOARD SHORTCUTS
════════════════════════════════════════════ */
function getVariantIcon(label) {
  switch (label) {
    case 'شامي': return '🥖';
    case 'بلدي': return '🫓';
    case 'فينو': return '🥖';
    case 'صغير': return '🥣';
    case 'وسط':  return '🥣';
    case 'كبير': return '🍲';
    default:     return '✨';
  }
}

function getVariantDescription(label) {
  switch (label) {
    case 'شامي': return 'عيش شامي طازج';
    case 'بلدي': return 'عيش بلدي طازج';
    case 'فينو': return 'عيش فينو طازج';
    case 'صغير': return 'حجم صغير';
    case 'وسط':  return 'حجم وسط';
    case 'كبير': return 'حجم عائلي كبير';
    default:     return `نوع: ${label}`;
  }
}

function openVariantModal(group) {
  currentVariantGroup = group;
  $('variantModalTitle').textContent = group.baseName;
  $('variantModalSub').textContent = `${group.category} • ${group.variants.length} اختيارات متاحة`;

  const optionsHtml = group.variants.map((v, idx) => {
    const hotkey = idx + 1;
    const icon = getVariantIcon(v.label);
    const desc = getVariantDescription(v.label);

    return `
      <button class="variant-choice-btn" data-variant-id="${v.id}" data-idx="${idx}" title="اضغط أو اضغط [${hotkey}] في لوحة المفاتيح">
        <span class="v-num-badge">${hotkey}</span>
        <span class="v-icon">${icon}</span>
        <div class="v-center-text">
          <span class="v-label">${esc(v.label)}</span>
          <span class="v-subdesc">${esc(desc)}</span>
        </div>
        <div class="v-price-badge">${money(v.price)}</div>
      </button>
    `;
  }).join('');

  $('variantModalBody').innerHTML = `
    <div class="variant-options-grid">
      ${optionsHtml}
    </div>
    <div class="variant-modal-hint">
      💡 يمكنك الضغط مباشرة بالماوس/اللمس أو الضغط على رقم [1] أو [2] أو [3] في لوحة المفاتيح للاختيار السريع.
    </div>
  `;

  // Attach button clicks
  $('variantModalBody').querySelectorAll('.variant-choice-btn').forEach(btn => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.idx);
      selectVariantOption(group, idx);
    };
  });

  $('variantModal').style.display = 'grid';
  $('variantModal').setAttribute('aria-hidden', 'false');
  $('variantModal').classList.remove('hidden');
}

function selectVariantOption(group, idx) {
  if (!group || !group.variants[idx]) return;
  const v = group.variants[idx];
  addVariantToCart(v.id, group.baseName, v.label, v.price, group.category);
  closeVariantModal();
}

function addVariantToCart(variantId, baseName, variantLabel, price, category) {
  const formattedName = `${baseName} (${variantLabel})`;
  const found = cart.find(x => x.id === variantId);
  if (found) {
    found.qty++;
  } else {
    cart.push({
      id: variantId,
      name: formattedName,
      category,
      price: Number(price),
      qty: 1,
      note: ''
    });
  }
  renderCart(variantId);
  setStatus(`✅ تمت إضافة "${formattedName}" إلى الطلب`, 'ok');
}

function closeVariantModal() {
  if ($('variantModal')) {
    $('variantModal').style.display = 'none';
    $('variantModal').classList.add('hidden');
    $('variantModal').setAttribute('aria-hidden', 'true');
  }
  currentVariantGroup = null;
}

if ($('closeVariantModal')) {
  $('closeVariantModal').addEventListener('click', closeVariantModal);
}
if ($('variantModal')) {
  $('variantModal').addEventListener('click', e => {
    if (e.target === $('variantModal')) closeVariantModal();
  });
}

window.addEventListener('keydown', e => {
  const modal = $('variantModal');
  if (!modal || modal.classList.contains('hidden')) return;
  if (e.key === 'Escape') {
    closeVariantModal();
    return;
  }
  if (!currentVariantGroup) return;
  const num = parseInt(e.key, 10);
  if (!isNaN(num) && num >= 1 && num <= currentVariantGroup.variants.length) {
    e.preventDefault();
    selectVariantOption(currentVariantGroup, num - 1);
  }
});

function parseLocalizedNumber(value) {
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  const normalized = String(value || '')
    .replace(/[٠-٩]/g, digit => String(arabicDigits.indexOf(digit)))
    .replace(/٫/g, '.')
    .replace(/[٬,]/g, '')
    .replace(/[^\d.-]/g, '');
  return Number(normalized);
}

function openLooseItemPriceModal(product) {
  const allowsCustomName = product.customItem === true;
  showModal('تسعير صنف سايب', `
    <div class="form-grid">
      <div class="form-field full">
        <label for="looseItemName">اسم الصنف</label>
        <input id="looseItemName" value="${esc(product.name)}" ${allowsCustomName ? 'placeholder="اكتب اسم العنصر"' : 'readonly'}>
      </div>
      <div class="form-field full">
        <label for="looseItemPrice">السعر بالجنيه</label>
        <input id="looseItemPrice" type="text" inputmode="decimal" autocomplete="off" dir="ltr" value="${Number(product.price) || 10}" aria-label="السعر الافتراضي قابل للتعديل">
      </div>
    </div>
    <div class="modal-actions">
      <button class="primary" id="saveLooseItem">حفظ وإضافة للطلب</button>
      <button id="cancelLooseItem">خروج</button>
    </div>
  `);

  const nameInput = $('looseItemName');
  const priceInput = $('looseItemPrice');
  const saveLooseItem = async () => {
    const itemName = nameInput.value.trim();
    const rawPrice = priceInput.value.trim();
    const price = parseLocalizedNumber(rawPrice);
    if (!itemName) {
      await appAlert('اكتب اسم العنصر.');
      nameInput.focus();
      return;
    }
    if (!rawPrice || !Number.isFinite(price) || price < 0) {
      await appAlert('أدخل سعرًا صحيحًا.');
      priceInput.focus();
      return;
    }

    cart.push({
      id: product.id + '_' + Date.now(),
      name: itemName,
      category: product.category,
      price,
      qty: 1,
      note: ''
    });
    closeModal();
    renderCart(cart[cart.length - 1].id);
    setStatus(`تمت إضافة "${itemName}" إلى الطلب`, 'ok');
  };

  $('saveLooseItem').onclick = saveLooseItem;
  $('cancelLooseItem').onclick = closeModal;
  priceInput.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveLooseItem();
    }
  };
  // Text input accepts both Arabic-Indic and Western digits consistently in
  // the packaged Electron build; the save handler normalizes either format.
  (allowsCustomName ? nameInput : priceInput).focus();
  if (!allowsCustomName) priceInput.select();
}

function addToCart(id){
  const p = data.products.find(x => x.id === id);
  if(!p) return;

  if(String(p.category || '').trim() === 'سايب'){
    openLooseItemPriceModal(p);
    return;
  }

  const found = cart.find(x => x.id === id);
  if(found) found.qty++;
  else cart.push({ id: p.id, name: p.name, category: p.category, price: Number(p.price), qty: 1, note: '' });
  renderCart(id);
}

function showCartNoteSuggestions(input, dropdown){
  const query = normalizeArabic(input.value);
  const suggestions = Array.isArray(data.settings.cartNoteSuggestions)
    ? data.settings.cartNoteSuggestions
    : DEFAULT_CART_NOTE_SUGGESTIONS;
  const matches = suggestions
    .filter(note => !query || normalizeArabic(note).includes(query))
    .slice(0, 8);

  if (!matches.length) {
    dropdown.innerHTML = query
      ? '<div class="cart-note-suggestion-empty">ملاحظة جديدة — تُحفظ للاقتراحات عند الخروج من الحقل</div>'
      : '';
    dropdown.classList.toggle('open', Boolean(query));
    return;
  }

  dropdown.innerHTML = matches.map(note => `
    <button type="button" class="cart-note-suggestion" role="option" data-note-suggestion="${esc(note)}">
      <span>${esc(note)}</span><small>اختيار</small>
    </button>
  `).join('');
  dropdown.classList.add('open');
  dropdown.querySelectorAll('[data-note-suggestion]').forEach(button => {
    button.onmousedown = event => event.preventDefault();
    button.onclick = () => {
      input.value = button.dataset.noteSuggestion;
      const item = cart.find(entry => String(entry.id) === String(input.dataset.noteId));
      if (item) item.note = input.value;
      dropdown.classList.remove('open');
      input.focus();
    };
  });
}

async function rememberCartNoteSuggestion(value){
  const note = String(value || '').trim();
  const noteKey = normalizeArabic(note);
  if (!note || !noteKey) return;

  const previous = Array.isArray(data.settings.cartNoteSuggestions)
    ? [...data.settings.cartNoteSuggestions]
    : [...DEFAULT_CART_NOTE_SUGGESTIONS];
  if (previous.some(saved => normalizeArabic(saved) === noteKey)) return;

  const defaultKeys = new Set(DEFAULT_CART_NOTE_SUGGESTIONS.map(normalizeArabic));
  const custom = previous.filter(saved => !defaultKeys.has(normalizeArabic(saved)));
  data.settings.cartNoteSuggestions = [
    ...DEFAULT_CART_NOTE_SUGGESTIONS,
    ...custom.slice(-149),
    note
  ];
  if (!await persist()) data.settings.cartNoteSuggestions = previous;
}

/* ════════════════════════════════════════════
   CART
════════════════════════════════════════════ */
function renderCart(focusQuantityId = null){
  const el = $('cart');
  el.dataset.density = cart.length > 10 ? 'dense' : cart.length > 5 ? 'compact' : 'normal';
  if(!cart.length){
    el.innerHTML = EMPTY_CART_HTML;
  } else {
    el.innerHTML = cart.map(i => `
      <div class="cart-item${String(i.id) === String(selectedCartItemId) ? ' is-selected' : ''}" data-cart-id="${i.id}">
        <div class="cart-item-heading">
          <div class="cart-item-name" title="${esc(i.name)}">${esc(i.name)}</div>
        </div>
        <div class="cart-item-edit-row">
          <span class="cart-item-unit-price">${money(i.price)} ×</span>
          <div class="cart-quantity-controls">
            <button class="qty-btn" data-act="minus" data-id="${i.id}" aria-label="تقليل كمية ${esc(i.name)}">−</button>
            <input class="qty-input" type="text" inputmode="numeric" dir="ltr" value="${i.qty}" data-id="${i.id}" aria-label="كمية ${esc(i.name)}">
            <button class="qty-btn" data-act="plus" data-id="${i.id}" aria-label="زيادة كمية ${esc(i.name)}">+</button>
          </div>
          <span class="cart-item-equals">= <b>${money(i.price*i.qty)}</b></span>
          <button class="remove-btn cart-item-remove" data-act="remove" data-id="${i.id}" aria-label="حذف ${esc(i.name)}" title="حذف الصنف">×</button>
        </div>
        <div class="cart-note-row">
          <input class="cart-note-input" type="text" placeholder="ملاحظة الصنف..." title="اختر اقتراحًا أو اكتب ملاحظة جديدة" value="${esc(i.note)}" data-note-id="${i.id}" aria-label="ملاحظة ${esc(i.name)}" autocomplete="off">
          <div class="cart-note-suggestions" role="listbox" aria-label="اقتراحات ملاحظات الصنف"></div>
        </div>
      </div>`
    ).join('');
    el.querySelectorAll('.cart-item').forEach(row => {
      row.onclick = event => {
        if (event.target.closest('button, input')) return;
        selectedCartItemId = row.dataset.cartId;
        el.querySelectorAll('.cart-item').forEach(item => item.classList.toggle('is-selected', item === row));
      };
    });
    el.querySelectorAll('[data-act]').forEach(b => b.onclick = () => changeQty(b.dataset.id, b.dataset.act));
    el.querySelectorAll('.qty-input').forEach(inp => {
      inp.onchange = () => {
        const item = cart.find(x => x.id === inp.dataset.id);
        if(!item) return;
        const quantity = parseLocalizedNumber(inp.value);
        if(!Number.isInteger(quantity) || quantity < 1){
          inp.value = item.qty;
          return;
        }
        item.qty = quantity;
        setTimeout(renderCart, 0);
      };
      inp.onkeydown = e => { if(e.key === 'Enter'){ e.preventDefault(); inp.blur(); } };
    });
    if (focusQuantityId !== null) {
      const quantityInput = [...el.querySelectorAll('.qty-input')]
        .find(input => input.dataset.id === String(focusQuantityId));
      if (quantityInput) {
        quantityInput.focus({ preventScroll: true });
        quantityInput.select();
      }
    }
    el.querySelectorAll('.cart-note-input').forEach(inp => {
      const dropdown = inp.parentElement.querySelector('.cart-note-suggestions');
      inp.oninput = () => {
        const item = cart.find(x => x.id === inp.dataset.noteId);
        if(item) item.note = inp.value;
        showCartNoteSuggestions(inp, dropdown);
      };
      inp.onfocus = () => showCartNoteSuggestions(inp, dropdown);
      inp.onblur = () => {
        const item = cart.find(x => x.id === inp.dataset.noteId);
        if(item){
          item.note = inp.value.trim();
          inp.value = item.note;
        }
        const note = inp.value.trim();
        setTimeout(() => dropdown.classList.remove('open'), 180);
        if (note) rememberCartNoteSuggestion(note);
      };
      inp.onkeydown = e => {
        if(e.key === 'Enter'){
          e.preventDefault();
          const firstSuggestion = dropdown.querySelector('[data-note-suggestion]');
          if (firstSuggestion && dropdown.classList.contains('open')) firstSuggestion.click();
          else inp.blur();
        } else if (e.key === 'Escape') {
          dropdown.classList.remove('open');
        }
      };
    });
  }

  const subtotal = cart.reduce((s,i) => s+i.price*i.qty, 0);
  const count    = cart.reduce((s,i) => s+i.qty, 0);
  const fee      = mode==='delivery' ? Math.max(0, parseLocalizedNumber($('deliveryFeeInput').value)||0) : 0;
  $('itemsCount').textContent   = count;
  if ($('itemsCountTop')) $('itemsCountTop').textContent = count;
  $('subtotal').textContent     = money(subtotal);
  $('deliveryRow').classList.toggle('hidden', mode !== 'delivery');
  $('deliveryRow').parentElement.classList.toggle('has-delivery', mode === 'delivery');
  $('total').textContent        = money(subtotal + fee);
}

function changeQty(id, act){
  const i = cart.find(x => x.id === id);
  if(!i) return;
  if(act === 'plus')  i.qty++;
  if(act === 'minus') i.qty--;
  if(act === 'remove' || i.qty <= 0) cart = cart.filter(x => x.id !== id);
  renderCart();
}
function selectCartItem(id){
  const item = cart.find(entry => String(entry.id) === String(id));
  if (!item) return null;
  selectedCartItemId = item.id;
  return item;
}
function updateSelectedCartQuantity(quantity){
  const item = selectCartItem(selectedCartItemId) || selectCartItem(cart[0]?.id);
  if (!item) return;
  item.qty = Math.max(1, Math.min(999, Math.floor(Number(quantity) || 1)));
  renderCart(item.id);
}
function bindMainCartControls(){
  $('saveOrderEditBtn')?.addEventListener('click', () => saveOrderEdit());
  $('cancelOrderEditBtn')?.addEventListener('click', () => exitOrderEditAndReturn());
  $('clearCartBtn')?.addEventListener('click', async () => {
    if (!cart.length || !(await appConfirm('هل تريد مسح جميع الأصناف من السلة؟'))) return;
    cart = [];
    selectedCartItemId = null;
    keypadBuffer = '';
    renderCart();
  });
  $('posCircleSave')?.addEventListener('click', () => saveOrder(true));
  $('posCircleMinus')?.addEventListener('click', () => { const item = selectCartItem(selectedCartItemId) || selectCartItem(cart[0]?.id); if (item) changeQty(item.id, 'minus'); });
  $('posCirclePlus')?.addEventListener('click', () => { const item = selectCartItem(selectedCartItemId) || selectCartItem(cart[0]?.id); if (item) changeQty(item.id, 'plus'); });
  $('posCircleDelete')?.addEventListener('click', () => { const item = selectCartItem(selectedCartItemId) || selectCartItem(cart[0]?.id); if (item) { changeQty(item.id, 'remove'); selectedCartItemId = cart[0]?.id || null; } });
  $('posNoteQuickBtn')?.addEventListener('click', () => {
    const item = selectCartItem(selectedCartItemId) || selectCartItem(cart[0]?.id);
    if (!item) return;
    const input = document.querySelector(`.cart-note-input[data-note-id="${CSS.escape(String(item.id))}"]`);
    input?.focus();
  });
  $('posCashToggle')?.addEventListener('click', () => {
    const payment = $('paymentMethod');
    if (!payment) return;
    payment.selectedIndex = payment.selectedIndex === 0 ? 1 : 0;
    $('posCashToggle').textContent = payment.selectedIndex === 0 ? '💵 كاش' : '📱 فودافون كاش';
  });
  document.querySelectorAll('[data-quick-qty]').forEach(button => button.addEventListener('click', () => updateSelectedCartQuantity(button.dataset.quickQty)));
  $('posKeypad')?.addEventListener('click', event => {
    const button = event.target.closest('[data-key]');
    if (!button) return;
    const item = selectCartItem(selectedCartItemId) || selectCartItem(cart[0]?.id);
    if (!item) return;
    const key = button.dataset.key;
    if (key === 'back') keypadBuffer = keypadBuffer.slice(0, -1);
    else if (key === 'C') keypadBuffer = '';
    else keypadBuffer = `${keypadBuffer}${key}`.replace(/^0+(?=\d)/, '').slice(0, 3);
    item.qty = Math.max(1, Math.min(999, Number(keypadBuffer) || 1));
    renderCart(item.id);
  });
}

/* ════════════════════════════════════════════
   MODE & SEARCH
════════════════════════════════════════════ */
function updateMode({focusDeliveryPhone = false} = {}){
  document.querySelectorAll('.mode').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  const fields = $('deliveryFields');
  if (fields) {
    const isDelivery = mode === 'delivery';
    fields.classList.toggle('hidden', mode !== 'delivery');
    fields.classList.toggle('is-active-step', isDelivery);
    fields.hidden = !isDelivery;
    fields.setAttribute('aria-hidden', isDelivery ? 'false' : 'true');
    // Keep the delivery card and its inputs above neighboring cart content.
    fields.style.pointerEvents = mode === 'delivery' ? 'auto' : '';
  }

  const deliveryRow = $('deliveryRow');
  if (deliveryRow) {
    const isDelivery = mode === 'delivery';
    deliveryRow.classList.toggle('hidden', !isDelivery);
    deliveryRow.hidden = !isDelivery;
  }
  const arrivalTimeField = $('arrivalTimeField');
  if (arrivalTimeField) arrivalTimeField.classList.toggle('hidden', mode !== 'delivery');
  if (mode !== 'delivery') {
    ['customerName', 'phone', 'address', 'orderNotes', 'arrivalTime'].forEach(id => {
      const field = $(id);
      if (field) field.value = '';
    });
    document.querySelectorAll('.ac-dropdown').forEach(dropdown => {
      dropdown.innerHTML = '';
      dropdown.classList.remove('open');
    });
  }
  renderCart();
  if (focusDeliveryPhone && mode === 'delivery') {
    setStatus('وضع الدليفري جاهز — اكتب جزءًا من رقم الهاتف لاختيار العميل', 'ok');
    requestAnimationFrame(() => {
      const phoneInput = $('phone');
      if (!phoneInput) return;
      phoneInput.focus();
      phoneInput.select();
    });
  }
}
document.querySelectorAll('.mode').forEach(b => b.onclick = () => {
  mode = b.dataset.mode;
  updateMode({focusDeliveryPhone: mode === 'delivery'});
});

if($('search')){
  $('search').oninput = scheduleProductsRender;
  $('search').onkeydown = e => {
    if(e.key === 'Escape'){ $('search').value = ''; renderProducts(); }
  };
}
if($('clearSearch')){
  $('clearSearch').onclick = () => {
    if($('search')) $('search').value = '';
    renderProducts();
  };
}

/* ════════════════════════════════════════════
   CUSTOMER AUTOCOMPLETE & QUICK PICKER
════════════════════════════════════════════ */
function initCustomerAutocomplete(){
  // Defensive recovery: customer fields must remain editable in delivery mode.
  ['customerName', 'phone', 'address', 'orderNotes'].forEach(id => {
    const field = $(id);
    if (!field) return;
    field.disabled = false;
    field.readOnly = false;
    field.removeAttribute('disabled');
    field.removeAttribute('readonly');
    field.tabIndex = 0;
  });
  setupAutocomplete('customerName', 'name');
  setupAutocomplete('phone', 'phone');

  // Quick save customer button
  const saveBtn = $('quickSaveCustBtn');
  if(saveBtn){
    saveBtn.onclick = async () => {
      const name = ($('customerName') ? $('customerName').value : '').trim();
      const phone = ($('phone') ? $('phone').value : '').trim();
      const address = ($('address') ? $('address').value : '').trim();

      if(!phone && !name){
        await appAlert('يرجى كتابة رقم الهاتف أو اسم العميل على الأقل.');
        return;
      }
      const previousCustomers = JSON.parse(JSON.stringify(data.customers || []));
      upsertCustomer(name, phone, address);
      if(await persist()){
        setStatus(`✅ تم حفظ العميل "${name || phone}" في قاعدة البيانات بنجاح`, 'ok');
        await appAlert(`✅ تم حفظ بيانات العميل في قاعدة البيانات بنجاح!\nالاسم: ${name || '—'}\nالهاتف: ${phone || '—'}\nالعنوان: ${address || '—'}`);
      } else {
        data.customers = previousCustomers;
        rebuildCustomerSearchIndex();
      }
    };
  }

  // Quick pick customer button
  const pickBtn = $('pickCustomerBtn');
  if(pickBtn){
    pickBtn.onclick = () => showCustomerPickerModal();
  }
}

// Restore the cashier's editable controls after Windows wakes the app or
// Chromium resumes its renderer from an idle/background state. This never
// reloads the page, changes field values, or touches intentionally disabled
// controls in dialogs/settings.
function recoverCashierInputInteraction(){
  if (mode !== 'delivery') return;
  const editableFields = ['customerName', 'phone', 'address', 'orderNotes']
    .map(id => $(id))
    .filter(Boolean);
  let recoveredCount = 0;
  editableFields.forEach(field => {
    if (field.disabled || field.readOnly || field.tabIndex !== 0 || field.style.pointerEvents === 'none') {
      recoveredCount++;
      field.disabled = false;
      field.readOnly = false;
      field.tabIndex = 0;
      field.style.pointerEvents = 'auto';
      field.style.userSelect = 'text';
      field.style.webkitUserSelect = 'text';
    }
  });

  const deliveryFields = $('deliveryFields');
  if (deliveryFields && mode === 'delivery' && deliveryFields.style.pointerEvents !== 'auto') {
    deliveryFields.style.pointerEvents = 'auto';
  }

  if (recoveredCount) {
    console.warn(`Recovered ${recoveredCount} cashier input control(s) after app resume.`);
  }
}

function installInputInteractionRecovery(){
  if (inputRecoveryInstalled) return;
  inputRecoveryInstalled = true;

  const recoverAfterResume = () => {
    if (document.hidden) return;
    updateClock();
    window.requestAnimationFrame(recoverCashierInputInteraction);
  };

  window.addEventListener('focus', recoverAfterResume);
  document.addEventListener('visibilitychange', recoverAfterResume);
  window.addEventListener('pageshow', recoverAfterResume);

  setInterval(() => {
    if (!document.hidden) recoverCashierInputInteraction();
  }, 60000);
}

function setupAutocomplete(fieldId, searchKey){
  const input = $(fieldId);
  const dd = $(fieldId + '_dd');
  if(!input || !dd) return;

  input.addEventListener('input', () => {
    const rawVal = input.value;
    const q = normalizeArabic(rawVal);
    clearTimeout(autocompleteTimers.get(fieldId));
    autocompleteTimers.delete(fieldId);
    if(q.length < 1){ dd.innerHTML=''; dd.classList.remove('open'); return; }

    // Defer searching until typing pauses, use pre-normalized values, and stop
    // once enough suggestions are found so large customer lists stay responsive.
    dd.classList.remove('open');
    autocompleteTimers.set(fieldId, setTimeout(() => {
      autocompleteTimers.delete(fieldId);
      const matches = [];
      for (const entry of customerSearchIndex) {
        const primary = entry[searchKey];
        const secondary = searchKey === 'phone' ? entry.name : entry.phone;
        if (primary.includes(q) || secondary.includes(q)) {
          matches.push(entry.customer);
          if (matches.length === 8) break;
        }
      }

      if (!matches.length) { dd.innerHTML = ''; dd.classList.remove('open'); return; }

      dd.innerHTML = matches.map(c =>
        `<div class="ac-item" data-name="${esc(c.name)}" data-phone="${esc(c.phone)}" data-address="${esc(c.address||'')}">
          <div class="ac-line1">
            <span class="ac-name">${esc(c.name||'—')}</span>
            <span class="ac-phone">${esc(c.phone||'')}</span>
          </div>
          ${c.address ? `<div class="ac-addr">📍 ${esc(c.address)}</div>` : ''}
        </div>`
      ).join('');
      dd.classList.add('open');

      dd.querySelectorAll('.ac-item').forEach(item => {
        item.onmousedown = e => {
          e.preventDefault();
          fillCustomerFields(item.dataset.name, item.dataset.phone, item.dataset.address);
          dd.innerHTML = '';
          dd.classList.remove('open');
          setStatus(`تم اختيار العميل: ${item.dataset.name || item.dataset.phone}`, 'ok');
        };
      });
    }, 100));
  });

  input.addEventListener('blur', () => {
    clearTimeout(autocompleteTimers.get(fieldId));
    autocompleteTimers.delete(fieldId);
    setTimeout(() => { dd.innerHTML=''; dd.classList.remove('open'); }, 250);
  });
}

function fillCustomerFields(name, phone, address){
  if($('customerName')) $('customerName').value = name || '';
  if($('phone'))        $('phone').value        = phone || '';
  if($('address'))      $('address').value      = address || '';
}

function showCustomerPickerModal(){
  const custs = [...customerSearchIndex].sort((a,b) =>
    (Number(b.customer.orderCount)||0) - (Number(a.customer.orderCount)||0)
  );

  function renderList(searchQuery = ''){
    const sq = normalizeArabic(searchQuery);
    const filtered = [];
    for (const entry of custs) {
      if (!sq || entry.name.includes(sq) || entry.phone.includes(sq) || entry.address.includes(sq)) {
        filtered.push(entry.customer);
        if (filtered.length === 100) break;
      }
    }

    const rows = filtered.map(c => `
      <div class="cust-picker-row" data-cname="${esc(c.name)}" data-cphone="${esc(c.phone)}" data-caddr="${esc(c.address||'')}">
        <div class="cpr-info">
          <div class="cpr-name">👤 ${esc(c.name||'عميل بدون اسم')}</div>
          <div class="cpr-phone">📞 ${esc(c.phone||'—')}</div>
          ${c.address ? `<div class="cpr-addr">📍 ${esc(c.address)}</div>` : ''}
        </div>
        <button class="primary" style="padding:6px 14px;font-size:12.5px">اختيار للطلب ⏎</button>
      </div>
    `).join('') || '<div class="empty" style="padding:24px">لا يوجد عملاء مطابقون للبحث</div>';

    $('custPickerList').innerHTML = rows;

    $('custPickerList').querySelectorAll('.cust-picker-row').forEach(row => {
      row.onclick = () => {
        fillCustomerFields(row.dataset.cname, row.dataset.cphone, row.dataset.caddr);
        closeModal();
        setStatus(`تم اختيار العميل ${row.dataset.cname || row.dataset.cphone}`, 'ok');
      };
    });
  }

  showModal('👥 اختيار عميل مسجل', `
    <div style="display:flex;flex-direction:column;gap:12px;max-width:580px;margin:0 auto">
      <input type="text" id="custPickerSearch" placeholder="🔍 ابحث بالاسم أو رقم الهاتف أو العنوان..." autofocus>
      <div id="custPickerList" class="cust-picker-list" style="max-height:50vh;overflow-y:auto;border:1px solid #dce6e8;border-radius:12px;padding:6px;display:flex;flex-direction:column;gap:6px"></div>
    </div>
  `);

  renderList();

  const searchInp = $('custPickerSearch');
  if(searchInp){
    let searchTimer = null;
    searchInp.oninput = () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => renderList(searchInp.value), 100);
    };
  }
}

function upsertCustomer(name, phone, address){
  if(!phone && !name) return;
  if(!Array.isArray(data.customers)) data.customers = [];
  const existing = data.customers.find(c => (phone && c.phone === phone) || (name && c.name === name));
  if(existing){
    existing.name    = name || existing.name;
    existing.phone   = phone || existing.phone;
    existing.address = address || existing.address;
    existing.lastOrder = new Date().toISOString();
    existing.orderCount = (existing.orderCount||0) + 1;
  } else {
    data.customers.push({
      id: 'cust_'+Date.now(),
      name, phone, address,
      createdAt: new Date().toISOString(),
      lastOrder: new Date().toISOString(),
      orderCount: 1
    });
  }
  rebuildCustomerSearchIndex();
}

/* ════════════════════════════════════════════
   ORDER
════════════════════════════════════════════ */
function makeOrder(){
  if(!cart.length){ setStatus('أضف صنفًا واحدًا على الأقل أولًا','error'); return null; }
  if(mode==='delivery' && !$('phone').value.trim()){
    setStatus('اكتب رقم هاتف عميل الدليفري أولًا','error');
    $('phone').focus();
    return null;
  }
  const subtotal = cart.reduce((s,i) => s+i.price*i.qty, 0);
  const fee      = mode==='delivery' ? Math.max(0, parseLocalizedNumber($('deliveryFeeInput').value)||0) : 0;
  // Delivery and takeaway use independent sequences. This also recovers correctly
  // when an older data file has a stale shared nextOrderNumber value.
  const num = String(Math.max(1, getNextOrderNumberForMode(mode))).padStart(5, '0');
  return {
    id: Date.now().toString(),
    shiftId: data.currentShift ? data.currentShift.id : 'shift_default',
    number: num, mode,
    typeLabel: mode==='delivery'?'دليفري':'تيك أواي',
    date: new Date().toLocaleString('ar-EG'),
    timestamp: new Date().toISOString(),
    customerName: mode === 'delivery' ? $('customerName').value.trim() : '',
    phone:        mode === 'delivery' ? $('phone').value.trim() : '',
    address:      mode === 'delivery' ? $('address').value.trim() : '',
    notes:        mode === 'delivery' ? $('orderNotes').value.trim() : '',
    arrivalTime:  mode === 'delivery' && $('arrivalTime') ? $('arrivalTime').value : '',
    paymentMethod: normalizePaymentMethod($('paymentMethod').value),
    items:   cart.map(i => ({...i})),
    subtotal, deliveryFee: fee, total: subtotal+fee,
    status: 'مكتمل'
  };
}


function computeOrderItemChanges(originalItems, editedItems){
  const norm = (items) => (Array.isArray(items) ? items : []).map(it => ({
    key: String(it.id || it.name || ''),
    name: String(it.name || ''),
    qty: Math.max(0, Number(it.qty || 0))
  }));
  const a = norm(originalItems);
  const b = norm(editedItems);
  const mapA = new Map();
  const mapB = new Map();
  a.forEach(it => { const k = it.key + '::' + it.name; mapA.set(k, (mapA.get(k) || 0) + it.qty); });
  b.forEach(it => { const k = it.key + '::' + it.name; mapB.set(k, (mapB.get(k) || 0) + it.qty); });
  const keys = new Set([...mapA.keys(), ...mapB.keys()]);
  const additions = [];
  const removals = [];
  keys.forEach(k => {
    const before = mapA.get(k) || 0;
    const after = mapB.get(k) || 0;
    const name = k.split('::').slice(1).join('::') || k.split('::')[0];
    if (after > before) additions.push({ name, qty: after - before });
    else if (before > after) removals.push({ name, qty: before - after });
  });
  return { additions, removals };
}

function captureMainScreenSnapshot(){
  return {
    mode,
    cart: JSON.parse(JSON.stringify(cart || [])),
    selectedCartItemId,
    customerName: $('customerName')?.value || '',
    phone: $('phone')?.value || '',
    address: $('address')?.value || '',
    orderNotes: $('orderNotes')?.value || '',
    arrivalTime: $('arrivalTime')?.value || '',
    deliveryFee: $('deliveryFeeInput')?.value || '10',
    paymentMethod: normalizePaymentMethod($('paymentMethod')?.value || CASH_PAYMENT),
    activeCategory: (typeof activeCategory !== 'undefined' ? activeCategory : '')
  };
}

function restoreMainScreenSnapshot(snapshot){
  if (!snapshot) return;
  mode = snapshot.mode || 'takeaway';
  cart = Array.isArray(snapshot.cart) ? JSON.parse(JSON.stringify(snapshot.cart)) : [];
  selectedCartItemId = snapshot.selectedCartItemId || null;
  activeCategory = snapshot.activeCategory || (typeof activeCategory !== 'undefined' ? activeCategory : '');
  if ($('customerName')) $('customerName').value = snapshot.customerName || '';
  if ($('phone')) $('phone').value = snapshot.phone || '';
  if ($('address')) $('address').value = snapshot.address || '';
  if ($('orderNotes')) $('orderNotes').value = snapshot.orderNotes || '';
  if ($('arrivalTime')) $('arrivalTime').value = snapshot.arrivalTime || '';
  if ($('deliveryFeeInput')) $('deliveryFeeInput').value = snapshot.deliveryFee || '10';
  if ($('paymentMethod')) $('paymentMethod').innerHTML = (typeof paymentOptionsHtml === 'function' ? paymentOptionsHtml(snapshot.paymentMethod || CASH_PAYMENT) : `<option>${String(snapshot.paymentMethod || CASH_PAYMENT)}</option>`);
  updateMode();
  renderProducts();
  renderCart();
  updateOrderEditUi();
}

function updateOrderEditUi(){
  const banner = $('orderEditBanner');
  const isEditing = Boolean(editingOrderId);
  if (banner) {
    banner.classList.toggle('hidden', !isEditing);
    banner.style.display = isEditing ? '' : 'none';
  }
  const num = $('editingOrderNumber');
  if (num) num.textContent = editingOriginalOrder?.number ? `#${editingOriginalOrder.number}` : '';
  const saveBtn = $('saveOrderEditBtn');
  if (saveBtn) {
    saveBtn.classList.toggle('hidden', !isEditing);
    saveBtn.style.display = isEditing ? '' : 'none';
  }
  const cancelBtn = $('cancelOrderEditBtn');
  if (cancelBtn) {
    cancelBtn.classList.toggle('hidden', !isEditing);
    cancelBtn.style.display = isEditing ? '' : 'none';
  }
  const savePrint = $('savePrint');
  if (savePrint) savePrint.style.display = isEditing ? 'none' : '';
  const saveOnly = $('saveOnly');
  if (saveOnly) saveOnly.style.display = isEditing ? 'none' : '';
}

function beginOrderEdit(orderId, returnTo = 'delivery'){
  const order = (data.orders || []).find(o => o.id === orderId);
  if (!order) {
    appAlert('تعذر العثور على الأوردر.');
    return;
  }
  editingOrderId = order.id;
  editingOriginalOrder = JSON.parse(JSON.stringify(order));
  orderEditReturnTo = returnTo || 'delivery';
  orderEditScreenSnapshot = captureMainScreenSnapshot();
  orderEditOriginalPaymentSelect = '';

  mode = order.mode === 'delivery' ? 'delivery' : 'takeaway';
  cart = (order.items || []).map(item => ({ ...item }));
  selectedCartItemId = cart[0]?.id || null;
  keypadBuffer = '';

  if ($('customerName')) $('customerName').value = order.customerName || '';
  if ($('phone')) $('phone').value = order.phone || '';
  if ($('address')) $('address').value = order.address || '';
  if ($('orderNotes')) $('orderNotes').value = order.notes || '';
  if ($('arrivalTime')) $('arrivalTime').value = order.arrivalTime || '';
  if ($('deliveryFeeInput')) $('deliveryFeeInput').value = String(Number(order.deliveryFee || 10));
  if ($('paymentMethod')) $('paymentMethod').innerHTML = (typeof paymentOptionsHtml === 'function' ? paymentOptionsHtml(order.paymentMethod || CASH_PAYMENT) : `<option>${String(order.paymentMethod || CASH_PAYMENT)}</option>`);

  closeModal();
  updateMode();
  renderCart();
  updateOrderEditUi();
  setStatus(`تم تحميل تعديل الأوردر #${order.number || ''}. أجرِ التعديلات واحفظها.`, '');
}

function exitOrderEditAndReturn(){
  const snap = orderEditScreenSnapshot;
  editingOrderId = null;
  editingOriginalOrder = null;
  orderEditOriginalPaymentSelect = '';
  const returnTo = orderEditReturnTo || 'delivery';
  orderEditReturnTo = 'delivery';
  orderEditScreenSnapshot = null;
  restoreMainScreenSnapshot(snap);
  if (returnTo === 'delivery' && typeof showDeliveryOrdersPage === 'function') showDeliveryOrdersPage();
  else if (returnTo === 'shift' && typeof showShiftOrdersManager === 'function') showShiftOrdersManager();
  else if (returnTo === 'cashier' && typeof showCashierShiftAuditModal === 'function') showCashierShiftAuditModal();
}

async function saveOrder(print){
  const order = makeOrder();
  if(!order) return;

  const previousCustomers = JSON.parse(JSON.stringify(data.customers || []));
  upsertCustomer(order.customerName, order.phone, order.address);

  const previousGlobalNext = Math.max(1, Math.floor(Number(data.settings.nextOrderNumber) || 1));
  const previousShiftNext = Math.max(1, Math.floor(Number(data.currentShift && data.currentShift.nextOrderNumber) || previousGlobalNext));
  const sequenceKey = mode === 'delivery' ? 'nextDeliveryOrderNumber' : 'nextTakeawayOrderNumber';
  const previousGlobalSequenceNext = Math.max(1, Math.floor(Number(data.settings[sequenceKey]) || 1));
  const previousShiftSequenceNext = Math.max(1, Math.floor(Number(data.currentShift && data.currentShift[sequenceKey]) || previousGlobalSequenceNext));
  const previousShiftCount = Number(data.currentShift && data.currentShift.orderCount) || 0;

  data.orders.unshift(order);
  const nextAfterOrder = Math.max(1, Number(order.number) || previousShiftNext) + 1;
  data.settings.nextOrderNumber = nextAfterOrder;
  data.settings[sequenceKey] = nextAfterOrder;
  if (data.currentShift) {
    data.currentShift.orderCount = previousShiftCount + 1;
    data.currentShift.nextOrderNumber = nextAfterOrder;
    data.currentShift[sequenceKey] = nextAfterOrder;
  }
  if(!await persist()){
    data.customers = previousCustomers;
    rebuildCustomerSearchIndex();
    data.orders.shift();
    data.settings.nextOrderNumber = previousGlobalNext;
    data.settings[sequenceKey] = previousGlobalSequenceNext;
    if (data.currentShift) {
      data.currentShift.orderCount = previousShiftCount;
      data.currentShift.nextOrderNumber = previousShiftNext;
      data.currentShift[sequenceKey] = previousShiftSequenceNext;
    }
    return;
  }

  // Do not block the cashier screen while Electron prepares the hidden print window,
  // waits for fonts/layout, and talks to the printer. The order is already durable;
  // let the cashier start the next order while the same print job finishes in the background.
  if(print){
    const kind = mode==='delivery'?'kitchen':'cashier';
    setStatus(`تم حفظ الطلب ${order.number} — جاري الإرسال للطابعة...`,'ok');
    Promise.resolve()
      .then(() => window.posAPI.printJob({...order, kind}))
      .then(printResult => {
        if(printResult && printResult.success) setStatus(`تم حفظ الطلب ${order.number} وإرساله للطابعة ${printResult.printerName}`,'ok');
        else setStatus(`تم حفظ الطلب، لكن الطباعة فشلت: ${printResult?.failureReason||'راجع اسم الطابعة وإعداداتها'}`,'error');
      })
      .catch(e => setStatus('تم حفظ الطلب لكن حدث خطأ بالطباعة: '+e.message,'error'));
  } else {
    setStatus(`تم حفظ الطلب ${order.number}`,'ok');
  }

  cart = [];
  ['customerName','phone','address','orderNotes'].forEach(id => { const el=$(id); if(el) el.value=''; });
  clearTime12Picker('arrivalTime');
  $('deliveryFeeInput').value = String(Math.max(0, Number(data.settings.deliveryFee ?? 10) || 0));
  renderCart();
}


function buildKitchenUpdateJobFromChanges(order, changes, baseOrder){
  const source = baseOrder || order;
  return {
    kind: 'kitchen-update',
    number: source.number,
    mode: source.mode,
    customerName: source.customerName || '',
    phone: source.phone || '',
    address: source.address || '',
    createdAt: new Date().toISOString(),
    additions: changes.additions || [],
    removals: changes.removals || [],
    items: (order.items || []).map(item => ({ ...item }))
  };
}

async function saveOrderEdit(){
  if (isSavingOrder) return;
  if (!editingOrderId || !editingOriginalOrder) {
    await appAlert('لا يوجد تعديل نشط حاليًا.');
    return;
  }
  if (!cart.length) {
    await appAlert('لا يمكن حفظ أوردر بدون أصناف.');
    return;
  }
  const order = (data.orders || []).find(o => o.id === editingOrderId);
  if (!order) {
    await appAlert('تعذر العثور على الأوردر بعد الحفظ.');
    exitOrderEditAndReturn();
    return;
  }

  isSavingOrder = true;
  try {
    const originalItems = JSON.parse(JSON.stringify(editingOriginalOrder.items || []));
    const editedItems = JSON.parse(JSON.stringify(cart || []));
    const changes = computeOrderItemChanges(originalItems, editedItems);

    const deliveryFeeInput = parseLocalizedNumber($('deliveryFeeInput')?.value);
    const currentMode = mode === 'delivery' ? 'delivery' : 'takeaway';
    const deliveryFee = currentMode === 'delivery' ? Math.max(0, deliveryFeeInput || 0) : 0;
    const subtotal = editedItems.reduce((sum, item) => sum + (Number(item.price || 0) * Number(item.qty || 0)), 0);
    const total = subtotal + deliveryFee;

    order.mode = currentMode;
    order.items = editedItems;
    order.subtotal = subtotal;
    order.deliveryFee = deliveryFee;
    order.total = total;
    order.paymentMethod = normalizePaymentMethod($('paymentMethod')?.value || order.paymentMethod || CASH_PAYMENT);
    order.customerName = ($('customerName')?.value || '').trim();
    order.phone = ($('phone')?.value || '').trim();
    order.address = currentMode === 'delivery' ? ($('address')?.value || '').trim() : '';
    order.notes = ($('orderNotes')?.value || '').trim();
    order.arrivalTime = currentMode === 'delivery' ? ($('arrivalTime')?.value || '') : '';
    order.updatedAt = new Date().toISOString();

    const saved = await persist();
    if (!saved) {
      await appAlert('فشل حفظ تعديل الأوردر.');
      return;
    }

    if ((changes.additions && changes.additions.length) || (changes.removals && changes.removals.length)) {
      try {
        const source = editingOriginalOrder || order;
        const job = {
          kind: 'kitchen-update',
          number: source.number,
          mode: source.mode,
          customerName: source.customerName || '',
          phone: source.phone || '',
          address: source.address || '',
          createdAt: new Date().toISOString(),
          additions: changes.additions || [],
          removals: changes.removals || [],
          items: (order.items || []).map(item => ({ ...item }))
        };
        await window.posAPI.printJob(job);
      } catch (printErr) {
        console.warn('Kitchen update print failed:', printErr);
      }
    }

    const returnTo = orderEditReturnTo || 'delivery';
    editingOrderId = null;
    editingOriginalOrder = null;
    orderEditOriginalPaymentSelect = '';
    orderEditScreenSnapshot = null;
    orderEditReturnTo = 'delivery';
    setStatus(`تم حفظ تعديل الأوردر #${order.number || ''}.`, 'ok');
    updateShiftBadges();
    syncCashToggleButton();
    updateOrderEditUi();
    if (returnTo === 'delivery' && typeof showDeliveryOrdersPage === 'function') showDeliveryOrdersPage();
    else if (returnTo === 'shift' && typeof showShiftOrdersManager === 'function') showShiftOrdersManager();
    else if (typeof showCashierShiftAuditModal === 'function') showCashierShiftAuditModal();
  } finally {
    isSavingOrder = false;
  }
}

$('savePrint').onclick = () => saveOrder(true);

function localDayKey(value) {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function formatDeliveryElapsed(startTime) {
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - new Date(startTime).getTime()) / 1000));
  const hours = Math.floor(elapsedSeconds / 3600);
  const minutes = Math.floor((elapsedSeconds % 3600) / 60);
  const seconds = elapsedSeconds % 60;
  return [hours, minutes, seconds].map(value => String(value).padStart(2, '0')).join(':');
}

function parseArrivalClock(value) {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM|ص|م))?$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const period = match[3] ? match[3].toUpperCase() : '';
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  if (period) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (period === 'PM' || period === 'م' ? 12 : 0);
  } else if (hour < 0 || hour > 23) {
    return null;
  }
  return {hour, minute};
}

function formatArrivalTime12Hour(value) {
  const parsed = parseArrivalClock(value);
  if (!parsed) return String(value || '');
  const displayHour = parsed.hour % 12 || 12;
  const period = parsed.hour >= 12 ? 'م' : 'ص';
  return `${String(displayHour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')} ${period}`;
}

function time12PickerMarkup(id, value = '') {
  return `<span class="time12-picker" data-time-picker data-time-target="${esc(id)}">
    <select id="${esc(id)}" data-time-select data-time-initial="${esc(value)}" aria-label="وقت الوصول المطلوب، الساعة والدقيقة والفترة">
      <option value="">اختار الوقت</option>
    </select>
  </span>`;
}

function bindTime12Pickers(root = document) {
  root.querySelectorAll('.time12-picker').forEach(picker => {
    if (picker.dataset.timePickerBound === 'true') return;
    const target = $(picker.dataset.timeTarget);
    const timeSelect = picker.querySelector('[data-time-select]');
    if (!target || !timeSelect) return;

    const initialValue = target.value || timeSelect.dataset.timeInitial || '';
    if (arrivalTimeOptionsHtml === null) {
      const optionGroups = [];
      for (const period of ['AM', 'PM']) {
        const periodLabel = period === 'AM' ? 'ص' : 'م';
        const options = [];
        for (let hour12 = 1; hour12 <= 12; hour12++) {
          const hour24 = (hour12 % 12) + (period === 'PM' ? 12 : 0);
          for (let minute = 0; minute < 60; minute++) {
            const value = `${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
            const label = `${String(hour12).padStart(2, '0')}:${String(minute).padStart(2, '0')} ${periodLabel}`;
            options.push(`<option value="${value}">${label}</option>`);
          }
        }
        optionGroups.push(`<optgroup label="${period === 'AM' ? 'صباحًا' : 'مساءً'}">${options.join('')}</optgroup>`);
      }
      arrivalTimeOptionsHtml = '<option value="">اختار الوقت</option>' + optionGroups.join('');
    }
    timeSelect.innerHTML = arrivalTimeOptionsHtml;
    const current = parseArrivalClock(initialValue);
    if (current) timeSelect.value = `${String(current.hour).padStart(2, '0')}:${String(current.minute).padStart(2, '0')}`;
    picker.dataset.timePickerBound = 'true';
  });
}

function clearTime12Picker(targetId) {
  const target = $(targetId);
  if (target) target.value = '';
  document.querySelectorAll('.time12-picker').forEach(picker => {
    if (picker.dataset.timeTarget !== targetId) return;
    picker.querySelectorAll('select').forEach(select => { select.value = ''; });
  });
}

function getArrivalCountdown(value, now = new Date()) {
  const parsed = parseArrivalClock(value);
  if (!parsed) return {state: 'unscheduled', label: 'غير محدد'};
  const target = new Date(now);
  target.setHours(parsed.hour, parsed.minute, 0, 0);
  const delta = target.getTime() - now.getTime();
  if (Math.abs(delta) < 60000) return {state: 'due', label: 'موعد الخروج الآن'};
  const totalMinutes = Math.ceil(Math.abs(delta) / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const duration = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  return delta > 0
    ? {state: 'upcoming', label: duration}
    : {state: 'overdue', label: `تأخر ${duration}`};
}

function recalculateArchivedShift(shift) {
  const validOrders = (shift.orders || []).filter(order => order.status !== 'ملغي');
  shift.orderCount = validOrders.length;
  shift.grandTotal = validOrders.reduce((sum, order) => sum + Number(order.total || 0), 0);
  shift.cashTotal = paymentTotal(validOrders, 'cash');
  shift.cardTotal = validOrders.filter(order => order.paymentMethod === 'بطاقة')
    .reduce((sum, order) => sum + Number(order.total || 0), 0);
  shift.walletTotal = paymentTotal(validOrders, 'vodafone');
  shift.creditTotal = validOrders.filter(order => order.paymentMethod === 'آجل')
    .reduce((sum, order) => sum + Number(order.total || 0), 0);
  shift.legacyPaymentTotal = paymentTotal(validOrders, 'legacy');
}



function showDeliveryOrdersPage() {
  if (deliveryTimerInterval) clearInterval(deliveryTimerInterval);
  // Older saved orders may have the delivery label but no explicit mode field.
  // Treat those records as delivery orders as well, while keeping takeaway orders untouched.
  const isDeliveryOrder = order => Boolean(order && (
    order.mode === 'delivery' ||
    String(order.typeLabel || '').trim() === 'دليفري'
  ));
  // Keep every active delivery order visible, not only orders created today.
  // This prevents an order from disappearing because of a clock/time-zone
  // difference and lets the cashier manage outstanding courier work later.
  const todayOrders = (data.orders || []).filter(order =>
    isDeliveryOrder(order) &&
    order.status !== 'ملغي'
  );

  const savedCouriers = Array.isArray(data.settings.deliveryCouriers) ? data.settings.deliveryCouriers : [];
  const deletedCourierKeys = new Set(
    (Array.isArray(data.settings.deletedDeliveryCouriers) ? data.settings.deletedDeliveryCouriers : [])
      .map(name => String(name || '').trim().toLocaleLowerCase())
      .filter(Boolean)
  );
  const courierNameMap = new Map();
  [...savedCouriers, ...(data.orders || []).map(order => order.deliveryCourierName)]
    .map(name => String(name || '').trim())
    .filter(Boolean)
    .forEach(name => {
      const key = name.toLocaleLowerCase();
      if (!deletedCourierKeys.has(key) && !courierNameMap.has(key)) courierNameMap.set(key, name);
    });
  const courierNames = [...courierNameMap.values()].sort((a, b) => a.localeCompare(b, 'ar'));
  const selectedCourier = courierNames.find(name => name.toLocaleLowerCase() === String(selectedDeliveryCourierName || '').toLowerCase());
  selectedDeliveryCourierName = selectedCourier || '';

  const visibleOrders = [...todayOrders].filter(order => {
    if (deliveryPageTab === 'courier') return Boolean(order.deliveryAssignedAt && !order.deliveryCollectedAt);
    if (deliveryPageTab === 'delivered') {
      const isDelivered = Boolean(order.deliveryCollectedAt);
      const matchesCourier = !selectedDeliveryCourierName ||
        String(order.deliveryCourierName || '').trim().toLocaleLowerCase() === selectedDeliveryCourierName.toLocaleLowerCase();
      return isDelivered && matchesCourier;
    }
    return !order.deliveryAssignedAt && !order.deliveryCollectedAt;
  }).sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0));
  const pageTotal = visibleOrders.reduce((sum, order) => sum + Number(order.total || 0), 0);

  const orderRows = visibleOrders.map(order => {
    const isAssigned = Boolean(order.deliveryCourierName && order.deliveryAssignedAt && !order.deliveryCollectedAt);
    const status = order.deliveryCollectedAt
      ? `تم التسليم${order.deliveryCourierName ? ` - ${esc(order.deliveryCourierName)}` : ''}`
      : isAssigned ? `مع ${esc(order.deliveryCourierName)}`
      : String(order.status || '').trim() && String(order.status || '').trim() !== 'مكتمل'
        ? esc(order.status)
        : 'بانتظار التوزيع';
    const addr = esc(order.address || '-');
    return `
      <div class="ddv-row ${isAssigned ? 'is-assigned' : 'is-pending'}" data-order-id="${esc(order.id)}">
        <label class="ddv-check">
          <input type="checkbox" class="delivery-order-select" data-order-id="${esc(order.id)}" aria-label="تحديد الأوردر ${esc(order.number)}">
          <span></span>
        </label>
        <div class="ddv-num">#${esc(order.number)}</div>
        <div class="ddv-address" title="${addr}">${addr}</div>
        <div class="ddv-total">${money(order.total)}</div>
        <div class="ddv-status">${status}</div>
        <button class="icon-btn ddv-edit" type="button" data-edit-delivery-order="${esc(order.id)}" title="تعديل الطلب" aria-label="تعديل الطلب">✏️</button>
      </div>`;
  }).join('') || '<div class="ddv-empty">لا توجد أوردرات في هذه الحالة.</div>';

  const courierRows = courierNames.map(name => {
    const key = name.toLocaleLowerCase();
    const activeCount = (data.orders || []).filter(o => isDeliveryOrder(o) && o.status !== 'ملغي' && !o.deliveryCollectedAt && String(o.deliveryCourierName || '').trim().toLocaleLowerCase() === key).length;
    const selected = selectedDeliveryCourierName && selectedDeliveryCourierName.toLowerCase() === key;
    const pickClass = selected ? "ddv-courier-pick is-selected" : "ddv-courier-pick"; // class="ddv-courier-pick"
    return `
      <label class="${pickClass}">
        <input type="radio" name="deliveryCourierPick" value="${esc(name)}" ${selected ? 'checked' : ''}>
        <span class="ddv-courier-name">${esc(name)}</span>
        <span class="ddv-courier-count">${activeCount}</span>
      </label>`;
  }).join('') || '<div class="ddv-empty-side">لا يوجد مناديب مسجلون بعد.</div>';

  const html = `
    <section class="delivery-page delivery-page-v4">
      <div class="ddv-layout">
        <div class="ddv-main">
          <div class="ddv-main-head">
            <div class="ddv-title">
              <b>${deliveryPageTab === 'courier' ? 'مع المندوبين' : deliveryPageTab === 'delivered' ? `سجل التسليم${selectedDeliveryCourierName ? ` — ${esc(selectedDeliveryCourierName)}` : ''}` : 'بانتظار التوزيع'}</b>
              <small>${deliveryPageTab === 'delivered' && selectedDeliveryCourierName ? 'هذه كل الأوردرات التي تم تسليمها بواسطة الطيار المحدد.' : 'اختر الأوردرات وحدد مندوبًا واحدًا لتوزيعها بسرعة وتنظيم أكبر'}</small>
            </div>
            <label class="ddv-select-all"><input id="deliverySelectAll" type="checkbox"><span>تحديد الكل</span></label>
          </div>

          <div class="ddv-tabs" role="tablist" aria-label="حالات أوردرات الدليفري">
            <button type="button" role="tab" data-ddv-tab="pending" class="${deliveryPageTab === 'pending' ? 'is-active' : ''}">بانتظار التوزيع <b>${todayOrders.filter(o => !o.deliveryAssignedAt && !o.deliveryCollectedAt).length}</b></button>
            <button type="button" role="tab" data-ddv-tab="courier" class="${deliveryPageTab === 'courier' ? 'is-active' : ''}">مع المندوبين <b>${todayOrders.filter(o => o.deliveryAssignedAt && !o.deliveryCollectedAt).length}</b></button>
            <button type="button" role="tab" data-ddv-tab="delivered" class="${deliveryPageTab === 'delivered' ? 'is-active' : ''}">تم التسليم <b>${todayOrders.filter(o => o.deliveryCollectedAt).length}</b></button>
          </div>

          <div class="ddv-table-head" aria-hidden="true">
            <span></span>
            <span>رقم الأوردر</span>
            <span>العنوان</span>
            <span>الإجمالي</span>
            <span>الحالة</span>
            <span></span>
          </div>

          <div class="ddv-list delivery-order-list">${orderRows}</div>

          <div class="ddv-page-total">
            <span>إجمالي الفواتير المعروضة</span>
            <b id="deliveryPageTotal">${money(pageTotal)}</b>
            <small id="deliverySelectedTotal">المحدد: 0 أوردرات 0 ج.م</small>
          </div>
        </div>

        <aside class="ddv-side">
          <div class="ddv-side-head">
            <b>المناديب</b>
            <small>اختر مندوب واحد فقط</small>
          </div>
          <div class="ddv-couriers delivery-courier-roster">${courierRows}</div>

          <div class="ddv-add-courier">
            <input id="newDeliveryCourierName" type="text" placeholder="اسم مندوب جديد" maxlength="40">
            <button id="registerDeliveryCourier" class="secondary" type="button">إضافة</button>
          </div>

          <div class="ddv-actions">
            <button id="printSelectedForCourier" class="primary ddv-dispatch-btn" type="button"><span>🛵</span> توزيع/تغيير المندوب وطباعة المحدد</button>
            <button id="viewCourierHistoryBtn" class="secondary ddv-history-btn" type="button"><span>📋</span> عرض سجل الطيار المحدد</button>
            <button id="settleCourierBtn" class="secondary danger-text-btn" type="button">إنهاء حساب الطيار</button>
          </div>
          <p class="ddv-side-note">حدد أي أوردر، ثم اختر المندوب من القائمة واضغط الزر؛ وبذلك يمكنك توزيع الأوردر لأول مرة أو نقله إلى مندوب آخر، مع طباعة ريسيت كامل. زر إنهاء الحساب يطبع كشف المندوب بالعناوين والإجماليات ثم يقفل الأوردرات المحصلة.</p>
        </aside>
      </div>
    </section>`;

  showModal('بانتظار التوزيع', html, true);

  const modalBody = $('modalBody');
  const getSelectedOrderIds = () => Array.from(modalBody.querySelectorAll('.delivery-order-select:checked')).map(cb => cb.dataset.orderId).filter(Boolean);
  const getSelectedCourierName = () => {
    const picked = modalBody.querySelector('input[name="deliveryCourierPick"]:checked');
    return String(picked?.value || selectedDeliveryCourierName || '').trim();
  };
  const updateSelectedSummary = () => {
    const ids = new Set(getSelectedOrderIds());
    const selectedOrders = visibleOrders.filter(o => ids.has(String(o.id)));
    const sum = selectedOrders.reduce((s,o)=>s+Number(o.total||0),0);
    const el = modalBody.querySelector('#deliverySelectedTotal');
    if (el) el.textContent = `المحدد: ${selectedOrders.length} أوردرات ${money(sum)}`;
  };
  const refresh = () => { closeModal(); showDeliveryOrdersPage(); };

  modalBody.querySelectorAll('input[name="deliveryCourierPick"]').forEach(r => {
    r.addEventListener('change', () => {
      selectedDeliveryCourierName = String(r.value || '').trim();
      modalBody.querySelectorAll('.ddv-courier-pick').forEach(x => x.classList.toggle('is-selected', x.querySelector('input')?.checked));
    });
  });

  modalBody.querySelector('#viewCourierHistoryBtn')?.addEventListener('click', async () => {
    const courierName = getSelectedCourierName();
    if (!courierName) {
      await appAlert('اختر طيارًا أولًا لعرض كل الأوردرات التي قام بتوصيلها.');
      return;
    }
    selectedDeliveryCourierName = courierName;
    deliveryPageTab = 'delivered';
    refresh();
  });

  modalBody.querySelectorAll('[data-ddv-tab]').forEach(button => {
    button.addEventListener('click', () => {
      deliveryPageTab = button.dataset.ddvTab || 'pending';
      refresh();
    });
  });

  modalBody.querySelectorAll('.delivery-order-select').forEach(cb => cb.addEventListener('change', updateSelectedSummary));
  modalBody.querySelector('#deliverySelectAll')?.addEventListener('change', (e) => {
    modalBody.querySelectorAll('.delivery-order-select').forEach(cb => { cb.checked = e.target.checked; });
    updateSelectedSummary();
  });
  updateSelectedSummary();

  modalBody.querySelectorAll('[data-edit-delivery-order]').forEach(button => {
    button.addEventListener('click', () => {
      beginOrderEdit(button.dataset.editDeliveryOrder, 'delivery');
    });
  });

  modalBody.querySelector('#registerDeliveryCourier')?.addEventListener('click', async () => {
    const input = modalBody.querySelector('#newDeliveryCourierName');
    const name = String(input?.value || '').trim();
    if (!name) { input?.focus(); return; }
    data.settings.deliveryCouriers = Array.isArray(data.settings.deliveryCouriers) ? data.settings.deliveryCouriers : [];
    const key = name.toLowerCase();
    const exists = data.settings.deliveryCouriers.some(n => String(n).trim().toLowerCase() === key);
    if (!exists) data.settings.deliveryCouriers.push(name);
    data.settings.deletedDeliveryCouriers = (Array.isArray(data.settings.deletedDeliveryCouriers) ? data.settings.deletedDeliveryCouriers : [])
      .filter(n => String(n).trim().toLowerCase() !== key);
    selectedDeliveryCourierName = name;
    if (!(await persist())) return;
    refresh();
  });

  modalBody.querySelector('#printSelectedForCourier')?.addEventListener('click', async () => {
    const courierName = getSelectedCourierName();
    const ids = new Set(getSelectedOrderIds());
    const selectedOrders = visibleOrders.filter(o => ids.has(String(o.id)));
    if (!courierName) { await appAlert('اختر مندوبًا واحدًا فقط أولًا.'); return; }
    if (!selectedOrders.length) { await appAlert('حدد أوردرًا واحدًا على الأقل للطباعة.'); return; }

    // Assign selected orders to courier (keep existing feature)
    const now = new Date().toISOString();
    selectedOrders.forEach(order => {
      if (!order.deliveryCourierName || order.deliveryCollectedAt || !order.deliveryAssignedAt) {
        order.deliveryCourierName = courierName;
        order.deliveryAssignedAt = now;
      } else {
        order.deliveryCourierName = courierName;
      }
    });
    if (!(await persist())) return;

    for (const order of selectedOrders) {
      const job = {
        ...JSON.parse(JSON.stringify(order)),
        kind: 'customer',
        courierName: courierName,
        deliveryCourierName: courierName
      };
      try {
        const res = await window.posAPI.printJob(job);
        if (res && res.success === false) console.warn('Print failed', res.error);
      } catch (e) {
        console.warn('Print failed', e);
      }
    }

    await appAlert(`تم توزيع وطباعة ${selectedOrders.length} أوردرات للمندوب ${courierName}.`);
    refresh();
  });

  modalBody.querySelector('#settleCourierBtn')?.addEventListener('click', async () => {
    const courierName = getSelectedCourierName();
    if (!courierName) { await appAlert('اختر مندوبًا واحدًا فقط أولًا.'); return; }
    const key = courierName.toLowerCase();
    const courierOrders = (data.orders || []).filter(o =>
      o.mode === 'delivery' && o.status !== 'ملغي' && !o.deliveryCollectedAt &&
      String(o.deliveryCourierName || '').trim().toLowerCase() === key && o.deliveryAssignedAt
    );
    if (!courierOrders.length) { await appAlert('لا توجد أوردرات نشطة لهذا المندوب.'); return; }

    const settlement = {
      kind: 'courier-settlement',
      courierName,
      createdAt: new Date().toISOString(),
      orders: courierOrders.map(o => ({
        id: o.id,
        number: o.number,
        address: o.address || '-',
        total: Number(o.total || 0),
        customerName: o.customerName || '',
        phone: o.phone || '',
        items: Array.isArray(o.items) ? o.items : [],
        subtotal: Number(o.subtotal || 0),
        deliveryFee: Number(o.deliveryFee || 0),
        notes: o.notes || ''
      })),
      total: courierOrders.reduce((s,o)=>s+Number(o.total||0),0)
    };

    try {
      const res = await window.posAPI.printJob(settlement);
      if (res && res.success === false) {
        await appAlert('فشل طباعة كشف الحساب: ' + (res.error || ''));
        return;
      }
    } catch (e) {
      await appAlert('فشل طباعة كشف حساب الطيار.');
      return;
    }

    const now = new Date().toISOString();
    courierOrders.forEach(o => { o.deliveryCollectedAt = now; });
    if (!(await persist())) return;
    await appAlert(`تم إنهاء حساب ${courierName} وعدد ${courierOrders.length} أوردرات بإجمالي ${money(settlement.total)}.`);
    refresh();
  });
}


function showModal(title, html, isLarge = false){
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = html;
  const card = document.querySelector('.modal-card');
  if (card) {
    card.classList.toggle('modal-card-lg', !!isLarge);
  }
  $('modal').style.display = 'grid';
  $('modal').classList.remove('hidden');
}

function closeModal(){
  if (deliveryTimerInterval) clearInterval(deliveryTimerInterval);
  deliveryTimerInterval = null;
  $('modal').style.display = 'none';
  $('modal').classList.add('hidden');
  const card = document.querySelector('.modal-card');
  if (card) card.classList.remove('modal-card-lg');
  adminUnlocked = false; // Always re-lock admin area upon closing
}
$('closeModal').onclick = closeModal;
$('modal').onclick = e => { if(e.target===$('modal')) closeModal(); };

// Consistent in-app dialogs for notices, confirmations, and short text input.
// A queue prevents quick successive operations from replacing an open message.
const appDialogQueue = [];
let appDialogActive = null;

function appAlert(message, options = {}) {
  return enqueueAppDialog({type: 'notice', message, ...options});
}

function appConfirm(message, options = {}) {
  return enqueueAppDialog({type: 'confirm', message, ...options});
}

function appPrompt(message, options = {}) {
  return enqueueAppDialog({type: 'prompt', message, ...options});
}

function enqueueAppDialog(config) {
  return new Promise(resolve => {
    appDialogQueue.push({config, resolve, previousFocus: document.activeElement});
    renderNextAppDialog();
  });
}

function renderNextAppDialog() {
  if (appDialogActive || !appDialogQueue.length) return;
  const entry = appDialogQueue.shift();
  appDialogActive = entry;
  const {config} = entry;
  const message = String(config.message ?? '');
  const isPrompt = config.type === 'prompt';
  const isConfirm = config.type === 'confirm';
  const inferredKind = config.kind || (/(تعذر|تعذرت|فشل|فشلت|خطأ|لم يتم|راجع الطابعة)/.test(message)
    ? 'error'
    : /(حذف|استبدال|تصفية|نهائي)/.test(message) && isConfirm
      ? 'danger'
      : /(إلغاء|تقفيل)/.test(message) && isConfirm ? 'warning'
        : /(تحذير|اكتب|أدخل|حدد|تأكد|راجع)/.test(message) ? 'warning'
        : /(✅|نجح|نجاح|تم بنجاح|تم توزيع|تم حفظ|تم استيراد|تم تصدير|تم إرسال|تم حذف|تم تقفيل)/.test(message) ? 'success' : 'info');
  const themes = {
    success: {icon: '✓', label: 'تم بنجاح'},
    error: {icon: '!', label: 'تعذر إكمال الإجراء'},
    warning: {icon: '!', label: 'تنبيه'},
    danger: {icon: '🗑️', label: 'تأكيد الحذف'},
    info: {icon: 'i', label: 'رسالة النظام'}
  };
  const theme = themes[inferredKind] || themes.info;
  let root = document.getElementById('appDialogRoot');
  if (!root) {
    root = document.createElement('div');
    root.id = 'appDialogRoot';
    root.setAttribute('aria-hidden', 'true');
    document.body.appendChild(root);
  }
  root.style.display = 'block';
  root.style.pointerEvents = 'auto';
  root.setAttribute('aria-hidden', 'false');

  const title = config.title || (isConfirm ? (inferredKind === 'danger' ? 'تأكيد الإجراء' : 'هل تريد المتابعة؟') : theme.label);
  const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  root.innerHTML = `
    <div class="app-dialog-backdrop" data-app-dialog-backdrop>
      <section class="app-dialog-card app-dialog-${escapeHtml(inferredKind)}" role="${isConfirm ? 'alertdialog' : 'dialog'}" aria-modal="true" aria-labelledby="appDialogTitle" aria-describedby="appDialogMessage" dir="rtl">
        <div class="app-dialog-accent"></div>
        <div class="app-dialog-content">
          <div class="app-dialog-icon" aria-hidden="true">${theme.icon}</div>
          <div class="app-dialog-copy">
            <h2 id="appDialogTitle">${escapeHtml(title)}</h2>
            <div id="appDialogMessage" class="app-dialog-message">${escapeHtml(message)}</div>
            ${isPrompt ? `<input class="app-dialog-input" id="appDialogInput" type="text" autocomplete="off" aria-label="${escapeHtml(config.inputLabel || 'البيانات')}" placeholder="${escapeHtml(config.placeholder || '')}" value="${escapeHtml(config.defaultValue || '')}">` : ''}
          </div>
        </div>
        <div class="app-dialog-actions">
          ${isConfirm || isPrompt ? `<button class="app-dialog-button app-dialog-cancel" type="button" data-app-dialog-cancel>${escapeHtml(config.cancelText || 'إلغاء')}</button>` : ''}
          <button class="app-dialog-button app-dialog-primary ${inferredKind === 'danger' ? 'is-danger' : ''}" type="button" data-app-dialog-ok>${escapeHtml(isConfirm ? (config.confirmText || 'تأكيد') : isPrompt ? (config.submitText || 'حفظ') : (config.okText || 'حسنًا'))}</button>
        </div>
      </section>
    </div>`;

  const backdrop = root.querySelector('[data-app-dialog-backdrop]');
  const input = root.querySelector('#appDialogInput');
  const finish = value => {
    if (appDialogActive !== entry) return;
    root.innerHTML = '';
    root.style.display = 'none';
    root.style.pointerEvents = 'none';
    root.setAttribute('aria-hidden', 'true');
    appDialogActive = null;
    if (entry.previousFocus && entry.previousFocus.isConnected && !entry.previousFocus.disabled) {
      entry.previousFocus.focus();
    }
    entry.resolve(value);
    queueMicrotask(renderNextAppDialog);
  };
  root.querySelector('[data-app-dialog-ok]').onclick = () => finish(isConfirm ? true : isPrompt ? input.value : undefined);
  const cancelButton = root.querySelector('[data-app-dialog-cancel]');
  if (cancelButton) cancelButton.onclick = () => finish(isConfirm ? false : null);
  backdrop.onclick = event => {
    if (event.target === backdrop) finish(isConfirm ? false : isPrompt ? null : undefined);
  };
  root.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      finish(isConfirm ? false : isPrompt ? null : undefined);
    } else if (event.key === 'Enter' && (isPrompt || event.target === backdrop)) {
      event.preventDefault();
      finish(isConfirm ? true : isPrompt ? input.value : undefined);
    }
  };
  if (isPrompt) {
    input.focus();
    input.select();
  } else if (isConfirm && inferredKind === 'danger') {
    cancelButton.focus();
  } else {
    root.querySelector('[data-app-dialog-ok]').focus();
  }
}

/* ════════════════════════════════════════════
   ADMIN PIN SECURITY PROMPT (119627)
════════════════════════════════════════════ */
function promptAdminPin(onSuccess){
  if (adminUnlocked) {
    onSuccess();
    return;
  }

  const html = `
    <div class="pin-prompt-box">
      <div class="pin-icon-wrap">
        <span class="pin-icon">🔐</span>
      </div>
      <h3 class="pin-heading">منطقة الإدارة والوردية</h3>
      <p class="pin-sub">هذه الصفحة محمية برقم سري ولا يمكن للكاشير فتحها أو تعديل الطلبات المسجلة.</p>
      
      <div class="pin-input-wrap">
        <input type="password" id="adminPinInput" class="pin-input" placeholder="أدخل الرقم السري..." maxlength="10" autocomplete="off" autofocus>
        <button type="button" id="togglePinVis" class="pin-toggle-btn" title="إظهار / إخفاء">👁</button>
      </div>
      <div id="pinErrorMsg" class="pin-error hidden">❌ الرقم السري غير صحيح! تم رفض الدخول.</div>

      <div class="pin-keypad">
        <button class="pk-btn" data-num="1">1</button>
        <button class="pk-btn" data-num="2">2</button>
        <button class="pk-btn" data-num="3">3</button>
        <button class="pk-btn" data-num="4">4</button>
        <button class="pk-btn" data-num="5">5</button>
        <button class="pk-btn" data-num="6">6</button>
        <button class="pk-btn" data-num="7">7</button>
        <button class="pk-btn" data-num="8">8</button>
        <button class="pk-btn" data-num="9">9</button>
        <button class="pk-btn pk-clear" id="pkClear">مسح</button>
        <button class="pk-btn" data-num="0">0</button>
        <button class="pk-btn pk-back" id="pkBack">⌫</button>
      </div>

      <div class="modal-actions" style="margin-top:20px; justify-content:center;">
        <button class="primary pin-submit-btn" id="submitPinBtn">دخول الإدارة ⏎</button>
        <button class="secondary" id="cancelPinBtn">إلغاء</button>
      </div>
    </div>
  `;

  showModal('🔐 التحقق الأمني للإدارة', html);

  const inp = $('adminPinInput');
  const err = $('pinErrorMsg');

  if(inp) {
    setTimeout(() => inp.focus(), 100);
    inp.onkeydown = e => {
      if(e.key === 'Enter'){
        e.preventDefault();
        verifyPin();
      }
    };
  }

  $('togglePinVis').onclick = () => {
    inp.type = inp.type === 'password' ? 'text' : 'password';
  };

  document.querySelectorAll('.pk-btn[data-num]').forEach(b => {
    b.onclick = () => {
      inp.value += b.dataset.num;
      err.classList.add('hidden');
    };
  });

  $('pkClear').onclick = () => { inp.value = ''; err.classList.add('hidden'); };
  $('pkBack').onclick  = () => { inp.value = inp.value.slice(0, -1); err.classList.add('hidden'); };
  $('cancelPinBtn').onclick = closeModal;

  function verifyPin(){
    const entered = inp.value.trim();
    if(isValidAdminPin(entered)){
      adminUnlocked = true;
      onSuccess();
    } else {
      err.classList.remove('hidden');
      inp.value = '';
      inp.focus();
      const wrap = document.querySelector('.pin-prompt-box');
      if (wrap) {
        wrap.classList.add('shake');
        setTimeout(() => wrap.classList.remove('shake'), 400);
      }
    }
  }

  $('submitPinBtn').onclick = verifyPin;
}

// Shared close-shift action. The cashier view and admin manager both use this routine.
async function closeCurrentShiftAndStartNewShift(returnTo = 'manager') {
    if (!await appConfirm('هل تريد تقفيل الوردية الحالية وأرشفتها وبدء وردية جديدة؟\nسيتم الاحتفاظ بكل فواتير الوردية القديمة في الأرشيف، وسيبدأ ترقيم الوردية الجديدة من 1.')) return;

    const closingShift = data.currentShift || {
      id: 'shift_' + Date.now(),
      startTime: new Date().toISOString(),
      orderCount: 0,
      nextOrderNumber: 1,
      expenses: []
    };
    const currentShiftOrders = (data.orders || []).filter(o => orderBelongsToShift(o, closingShift));
    const vOrders = currentShiftOrders.filter(o => o.status !== 'ملغي');
    const closedGrand = vOrders.reduce((s,o)=>s+Number(o.total||0), 0);
    const closedCash = paymentTotal(vOrders, 'cash');
    const closedCard = vOrders.filter(o=>o.paymentMethod==='بطاقة').reduce((s,o)=>s+Number(o.total||0),0);
    const closedWallet = paymentTotal(vOrders, 'vodafone');
    const closedCredit = vOrders.filter(o=>o.paymentMethod==='آجل').reduce((s,o)=>s+Number(o.total||0),0);
    const closedLegacy = paymentTotal(vOrders, 'legacy');
    const shiftExpenses = Array.isArray(closingShift.expenses) ? JSON.parse(JSON.stringify(closingShift.expenses)) : [];
    const closedExpenseTotal = shiftExpenses.reduce((sum, expense) => sum + Math.max(0, Number(expense.amount) || 0), 0);
    const closedRemaining = Math.max(0, closedGrand - closedExpenseTotal);
    const closedKhawarij = Math.max(0, closedExpenseTotal - closedGrand);
    const now = new Date();
    const shiftRecord = {
      id: closingShift.id,
      shiftNumber: shiftsArchive.length + 1,
      date: now.toLocaleDateString('ar-EG'),
      dateIso: now.toISOString().slice(0, 10),
      startTime: closingShift.startTime || now.toISOString(),
      endTime: now.toISOString(),
      orderCount: vOrders.length,
      grandTotal: closedGrand,
      cashTotal: closedCash,
      cardTotal: closedCard,
      walletTotal: closedWallet,
      creditTotal: closedCredit,
      legacyPaymentTotal: closedLegacy,
      expenses: shiftExpenses,
      expenseTotal: closedExpenseTotal,
      remaining: closedRemaining,
      khawarij: closedKhawarij,
      orders: JSON.parse(JSON.stringify(currentShiftOrders))
    };

    // Protect against creating a duplicate archive record if an earlier attempt partially succeeded.
    const archiveIndex = shiftsArchive.findIndex(sh => sh.id === shiftRecord.id);
    const previousArchive = archiveIndex >= 0 ? shiftsArchive[archiveIndex] : null;
    if (archiveIndex >= 0) shiftsArchive[archiveIndex] = shiftRecord;
    else shiftsArchive.unshift(shiftRecord);

    try {
      await window.posAPI.saveShifts(shiftsArchive);
    } catch (error) {
      if (archiveIndex >= 0 && previousArchive) shiftsArchive[archiveIndex] = previousArchive;
      else shiftsArchive = shiftsArchive.filter(sh => sh.id !== shiftRecord.id);
      appAlert('تعذر حفظ أرشيف الوردية، لذلك لم يتم بدء وردية جديدة.\n' + error.message);
      return;
    }

    const previousShift = data.currentShift;
    const previousGlobalNext = data.settings.nextOrderNumber;
    const previousOrders = data.orders;
    data.orders = keepOrdersNotArchived(data.orders, shiftsArchive);
    data.currentShift = {
      id: 'shift_' + Date.now(),
      startTime: new Date().toISOString(),
      orderCount: 0,
      nextOrderNumber: 1,
      expenses: []
    };
    data.settings.nextOrderNumber = 1;

    if (!await persist()) {
      // Roll back in-memory state and archive if the new shift could not be saved.
      data.currentShift = previousShift;
      data.settings.nextOrderNumber = previousGlobalNext;
      data.orders = previousOrders;
      if (archiveIndex >= 0 && previousArchive) shiftsArchive[archiveIndex] = previousArchive;
      else shiftsArchive = shiftsArchive.filter(sh => sh.id !== shiftRecord.id);
      try { await window.posAPI.saveShifts(shiftsArchive); } catch (_) {}
      appAlert('تعذر حفظ الوردية الجديدة. لم يتم اعتماد التقفيل. حاول مرة أخرى بعد التأكد من صلاحية حفظ البيانات.');
      return;
    }

    const soldItems = new Map();
    vOrders.forEach(order => (order.items || []).forEach(item => {
      const key = String(item.name || '').trim();
      if (!key) return;
      const line = soldItems.get(key) || {name: key, qty: 0, total: 0};
      const qty = Number(item.qty) || 0;
      line.qty += qty;
      line.total += (Number(item.price) || 0) * qty;
      soldItems.set(key, line);
    }));
    const reportOrders = vOrders;
    let shiftPrintError = '';
    try {
      const closingPrint = await window.posAPI.printJob({
        kind: 'shift-report', shiftNumber: shiftRecord.shiftNumber, startTime: shiftRecord.startTime, endTime: shiftRecord.endTime,
        orderCount: shiftRecord.orderCount, grandTotal: shiftRecord.grandTotal,
        cashTotal: shiftRecord.cashTotal, walletTotal: shiftRecord.walletTotal,
        legacyPaymentTotal: shiftRecord.legacyPaymentTotal,
        expenseTotal: shiftRecord.expenseTotal, remaining: shiftRecord.remaining, khawarij: shiftRecord.khawarij,
        takeawayCount: reportOrders.filter(o => o.mode === 'takeaway').length,
        takeawayTotal: reportOrders.filter(o => o.mode === 'takeaway').reduce((sum, o) => sum + Number(o.total || 0), 0),
        deliveryCount: reportOrders.filter(o => o.mode === 'delivery').length,
        deliveryTotal: reportOrders.filter(o => o.mode === 'delivery').reduce((sum, o) => sum + Number(o.total || 0), 0)
      });
      if (!closingPrint.success) throw new Error(closingPrint.failureReason || 'تعذرت طباعة تقرير الوردية');
      const values = [...soldItems.values()];
      const itemsPrint = await window.posAPI.printJob({
        kind: 'shift-items-report',
        items: values.sort((a, b) => a.name.localeCompare(b.name, 'ar')),
        grandTotal: values.reduce((sum, item) => sum + item.total, 0)
      });
      if (!itemsPrint.success) throw new Error(itemsPrint.failureReason || 'تعذرت طباعة تقرير المنتجات');
    } catch (error) {
      shiftPrintError = `\nتعذر إكمال طباعة تقارير الإقفال: ${error.message}`;
    }

        if (shiftPrintError) await appAlert(shiftPrintError);

    data.pendingNewShiftSplash = true;
    await persist();
    await appAlert(`? ?? ????? ???????? ?????!\n??? ????? ${vOrders.length} ?????? ???????? ${money(closedGrand)}.\n???? ????? ????????? ????? ???? ????? ?????? ??? ??????.`);
    if (window.posAPI && typeof window.posAPI.quitApp === 'function') {
      await window.posAPI.quitApp();
      return;
    }
    delete data.pendingNewShiftSplash;
    await persist();
    shiftFilterRange = 'shift';
    shiftSearchText = '';
    if (returnTo === 'cashier') showCashierShiftAuditModal();
    else showShiftOrdersManager();

}

/* ????????????????????????????????????????????
   CASHIER SHIFT AUDIT (End of Day Drawer Check)
   Allowed for Cashier: VIEW ONLY, NO EDIT/DELETE
???????????????????????????????????????????? */

async function promptCashDrawerPin(onSuccess){
  const html = `
    <div class="pin-prompt-box">
      <div class="pin-icon-wrap">
        <span class="pin-icon">🔒</span>
      </div>
      <h3 class="pin-heading">كلمة سر درج الكاش</h3>
      <p class="pin-sub">أدخل كلمة سر درج الكاش لعرض إجمالي المبيعات ومبلغ درج الكاش.</p>
      <div class="pin-input-wrap">
        <input type="password" id="cashDrawerPinInput" class="pin-input" placeholder="أدخل كلمة سر درج الكاش..." maxlength="10" autocomplete="off" autofocus>
      </div>
      <div class="modal-actions" style="margin-top:20px; justify-content:center;">
        <button type="button" class="primary" id="submitCashDrawerPinBtn">تأكيد</button>
        <button type="button" class="secondary" id="cancelCashDrawerPinBtn">إلغاء</button>
      </div>
    </div>
  `;

  showModal('🔐 كلمة سر درج الكاش', html);

  const inp = $('cashDrawerPinInput');
  const submitBtn = $('submitCashDrawerPinBtn');
  const cancelBtn = $('cancelCashDrawerPinBtn');

  if(inp) {
    setTimeout(() => inp.focus(), 100);
    inp.onkeydown = e => {
      if(e.key === 'Enter'){
        e.preventDefault();
        submitBtn.onclick();
      }
    };
  }

  submitBtn.onclick = () => {
    if(!isValidCashDrawerPin(inp.value)) {
      inp.focus();
      return;
    }
    if (typeof onSuccess === 'function') onSuccess();
  };
  cancelBtn.onclick = () => closeModal();
}

function showCashierShiftAuditModal(options = {}){
  const revealCashDrawer = Boolean(options && options.revealCashDrawer);
  const shiftStartTime = data.currentShift && data.currentShift.startTime ? new Date(data.currentShift.startTime).getTime() : 0;
  // Filter cashier shift orders
  const shiftOrders = (data.orders || []).filter(o => {
    if (data.currentShift && data.currentShift.id) return orderBelongsToShift(o, data.currentShift);
    if (o.timestamp) return new Date(o.timestamp).getTime() >= shiftStartTime;
    return false;
  });

  const validOrders = shiftOrders.filter(o => o.status !== 'ملغي');
  const grandTotal = validOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);
  const cashTotal = paymentTotal(validOrders, 'cash');
  const walletTotal = paymentTotal(validOrders, 'vodafone');
  const legacyPaymentTotal = paymentTotal(validOrders, 'legacy');

  const takeawayOrders = validOrders.filter(o => o.mode === 'takeaway');
  const deliveryOrders = validOrders.filter(o => o.mode === 'delivery');

  const shiftStartFormatted = data.currentShift && data.currentShift.startTime
    ? new Date(data.currentShift.startTime).toLocaleTimeString('ar-EG', {hour:'2-digit', minute:'2-digit', day:'numeric', month:'numeric'})
    : '—';

  const rows = shiftOrders.map(o => {
    const isCanceled = o.status === 'ملغي';
    const itemsPreview = (o.items || []).map(i =>
      `<span class="cashier-audit-item"><b>${esc(i.name)}</b><span>${i.qty} × ${money(i.price)}</span></span>`
    ).join('') || '<span class="cashier-audit-empty">لا توجد أصناف</span>';

    return `
      <article class="cashier-audit-order ${isCanceled ? 'is-canceled' : ''}">
        <div class="cashier-order-head">
          <b class="cashier-order-number">#${esc(o.number)}</b>
          <span class="badge ${o.mode==='delivery'?'badge-delivery':'badge-takeaway'}">${esc(o.typeLabel || o.mode)}</span>
          <time>${esc(o.date || (o.timestamp ? new Date(o.timestamp).toLocaleTimeString('ar-EG') : '—'))}</time>
          ${isCanceled ? '<span class="status-badge sb-canceled">ملغي</span>' : ''}
        </div>
        <div class="cashier-order-customer"><b>${esc(o.customerName || 'عميل نقدي')}</b>${o.phone ? `<span>${esc(o.phone)}</span>` : ''}</div>
        <div class="cashier-audit-items">${itemsPreview}</div>
        <div class="cashier-order-foot"><span class="badge badge-payment">${esc(paymentMethodLabel(o.paymentMethod))}</span><b class="cashier-order-total ${isCanceled?'canceled-text':''}">${money(o.total)}</b></div>
      </article>
    `;
  }).join('') || '<div class="cashier-audit-empty-state"><span>🧾</span><b>لا توجد فواتير في الوردية بعد</b><small>ستظهر الطلبات هنا بعد تسجيلها.</small></div>';

  const html = `
    <div class="cashier-audit-wrap cashier-audit-v2">
      <header class="cashier-audit-hero">
        <div class="cashier-audit-title"><span class="cashier-audit-icon">🧾</span><div><h3>مراجعة الوردية</h3><p>راجع المقبوضات ثم طابق مبلغ الكاش مع الدرج.</p></div></div>
        <div class="cashier-audit-shift-meta"><span class="pulse-indicator"></span><span>بدأت الوردية</span><b>${shiftStartFormatted}</b><i>${validOrders.length} فاتورة</i></div>
      </header>

      <section class="cashier-close-summary" aria-label="ملخص مبالغ الوردية">
        ${revealCashDrawer ? `<div class="cashier-cash-focus"><span>المبلغ المتوقع في درج الكاش</span><strong>${money(cashTotal)}</strong><small>عدّ النقدية في الدرج وقارنها بهذا المبلغ</small></div>` : `<div class="cashier-cash-focus cashier-cash-locked" id="cashDrawerLocked"><span>🔒 إجمالي المبيعات ومبلغ درج الكاش</span><small>هذا القسم متاح للمدير فقط. أدخل كلمة سر درج الكاش لعرض إجمالي المبيعات والمبلغ المتوقع في الدرج.</small><button class="secondary" id="revealCashDrawerBtn" type="button">عرض إجمالي المبيعات ومبلغ الدرج</button></div>`}
        <div class="cashier-payment-breakdown">
          ${revealCashDrawer ? `<div class="audit-stat audit-sales"><span>إجمالي المبيعات</span><b>${money(grandTotal)}</b></div>` : ''}
          <div class="audit-stat audit-wallet"><span>فودافون كاش</span><b>${money(walletTotal)}</b></div>
          ${legacyPaymentTotal > 0 ? `<div class="audit-stat audit-legacy"><span>مدفوعات سابقة</span><b>${money(legacyPaymentTotal)}</b></div>` : ''}
          <div class="audit-stat audit-takeaway"><span>تيك أواي</span><b>${takeawayOrders.length} طلب</b></div>
          <div class="audit-stat audit-delivery"><span>دليفري</span><b>${deliveryOrders.length} طلب</b></div>
        </div>
      </section>

      <section class="cashier-orders-panel">
        <div class="cashier-orders-heading"><div><h3>فواتير الوردية</h3><p>تفاصيل كل فاتورة مسجلة، من الأحدث إلى الأقدم.</p></div><span>${shiftOrders.length} طلب</span></div>
        <div class="cashier-audit-order-list">${rows}</div>
      </section>

      <footer class="cashier-audit-actions">
        <span>🔒 هذه الصفحة للمراجعة فقط. تعديل الفواتير متاح من لوحة المدير.</span>
        <div><button class="secondary" id="cashierPrintReportBtn">🖨️ طباعة ملخص الوردية</button><button class="shift-act-btn shift-new-btn" id="cashierCloseShiftBtn" type="button">تقفيل الوردية وبدء جديدة ↻</button><button class="cashier-audit-close" id="closeCashierAuditBtn">إغلاق</button></div>
      </footer>
    </div>
  `;

  showModal('📋 كشف تقفيل وردية الكاشير ومطابقة نقدية الدرج', html, true);

  $('closeCashierAuditBtn').onclick = closeModal;
  $('cashierCloseShiftBtn').onclick = () => closeCurrentShiftAndStartNewShift('cashier');
  $('revealCashDrawerBtn').onclick = async () => {
    await promptCashDrawerPin(() => showCashierShiftAuditModal({revealCashDrawer: true}));
  };

  const printCashierShiftReport = async () => {
    const expenseSummary = getCurrentShiftExpenseSummary();
    const payload = {
      kind: 'shift-report',
      startTime: data.currentShift ? data.currentShift.startTime : null,
      orderCount: validOrders.length,
      grandTotal,
      expenseTotal: expenseSummary.expenseTotal,
      remaining: expenseSummary.remaining,
      khawarij: expenseSummary.khawarij,
      cashTotal,
      walletTotal,
      legacyPaymentTotal,
      takeawayCount: takeawayOrders.length,
      takeawayTotal: takeawayOrders.reduce((s,o)=>s+Number(o.total||0),0),
      deliveryCount: deliveryOrders.length,
      deliveryTotal: deliveryOrders.reduce((s,o)=>s+Number(o.total||0),0)
    };
    try {
      const res = await window.posAPI.printJob(payload);
      if(res.success) appAlert('✅ تم إرسال ملخص الوردية إلى الطابعة بنجاح.');
      else appAlert('⚠️ فشلت الطباعة: ' + res.failureReason);
    } catch(e) {
      appAlert('خطأ أثناء الطباعة: ' + e.message);
    }
  };

  $('cashierPrintReportBtn').onclick = async () => {
    if (!revealCashDrawer) {
      await promptCashDrawerPin(() => showCashierShiftAuditModal({revealCashDrawer: true, autoPrint: true}));
      return;
    }
    await printCashierShiftReport();
  };

  if (revealCashDrawer && options.autoPrint === true) {
    printCashierShiftReport();
  }
}

// An order with a shiftId belongs only to that exact shift. Timestamp fallback is
// reserved for legacy orders that predate shiftId, so old orders do not leak into later shifts.

function getNextOrderNumberForMode(orderMode) {
  const shift = data && data.currentShift;
  const orders = Array.isArray(data?.orders) ? data.orders : [];
  const modeKey = orderMode === 'delivery' ? 'delivery' : 'takeaway';
  let maxNum = 0;
  for (const order of orders) {
    const isMatchingMode = order && (
      order.mode === modeKey ||
      (modeKey === 'delivery' && String(order.typeLabel || '').trim() === 'دليفري')
    );
    if (!isMatchingMode) continue;
    if (!orderBelongsToShift(order, shift)) continue;
    const n = Number.parseInt(String(order.number || ''), 10);
    if (Number.isFinite(n) && n > maxNum) maxNum = n;
  }
  return maxNum + 1;
}

function updateShiftBadges() {
  const shift = data && data.currentShift;
  const orders = Array.isArray(data?.orders) ? data.orders : [];
  const shiftOrders = orders.filter(o => orderBelongsToShift(o, shift));
  const count = shiftOrders.filter(o => o.status !== 'ملغي').length;
  const total = shiftOrders.filter(o => o.status !== 'ملغي').reduce((s,o)=>s+Number(o.total||0),0);
  const badge = document.getElementById('shiftOrdersBadge');
  if (badge) badge.textContent = String(count);
  const totalEl = document.getElementById('shiftTotalBadge');
  if (totalEl) totalEl.textContent = money(total);
}
function orderBelongsToShift(order, shift) {
  if (!order || !shift || !shift.id) return false;
  if (order.shiftId) return order.shiftId === shift.id;
  if (!order.timestamp || !shift.startTime) return false;
  const orderTime = new Date(order.timestamp).getTime();
  const shiftStart = new Date(shift.startTime).getTime();
  return Number.isFinite(orderTime) && Number.isFinite(shiftStart) && orderTime >= shiftStart;
}

/* ════════════════════════════════════════════
   SHIFT ORDERS MANAGER (Full Access for Admin)
   Includes: Current Shift & Monthly Inventory Archive
════════════════════════════════════════════ */
let adminActiveTab = 'current'; // 'current' | 'archive'
let shiftFilterRange = 'shift'; // 'shift' | 'today' | 'all'
let shiftFilterType = 'all';    // 'all' | 'takeaway' | 'delivery'
let shiftFilterPay  = 'all';    // 'all' | 'نقدي' | 'فودافون كاش' | 'legacy'
let shiftSearchText = '';
let archiveMonthFilter = 'all';

function getShiftOrders(){
  let list = [...(data.orders || [])];

  // 1. Range filter
  if (shiftFilterRange === 'shift') {
    const shiftStartTime = data.currentShift && data.currentShift.startTime ? new Date(data.currentShift.startTime).getTime() : 0;
    const shiftId = data.currentShift ? data.currentShift.id : null;
    list = list.filter(o => {
      if (data.currentShift && data.currentShift.id) return orderBelongsToShift(o, data.currentShift);
      if (o.timestamp) return new Date(o.timestamp).getTime() >= shiftStartTime;
      return false;
    });
  } else if (shiftFilterRange === 'today') {
    const todayStr = new Date().toDateString();
    list = list.filter(o => o.timestamp && new Date(o.timestamp).toDateString() === todayStr);
  }

  // 2. Type filter
  if (shiftFilterType === 'takeaway') list = list.filter(o => o.mode === 'takeaway');
  if (shiftFilterType === 'delivery') list = list.filter(o => o.mode === 'delivery');

  // 3. Payment filter
  if (shiftFilterPay !== 'all') list = list.filter(o => paymentMethodGroup(o.paymentMethod) === shiftFilterPay);

  // 4. Search query
  if (shiftSearchText) {
    const q = shiftSearchText.toLowerCase();
    list = list.filter(o =>
      String(o.number||'').includes(q) ||
      String(o.customerName||'').toLowerCase().includes(q) ||
      String(o.phone||'').includes(q) ||
      (o.items||[]).some(i => i.name.toLowerCase().includes(q))
    );
  }

  return list;
}

async function showShiftOrdersManager(){
  // Reload shifts archive
  try {
    shiftsArchive = (await window.posAPI.loadShifts()) || [];
  } catch(e) {}

  if (adminActiveTab === 'archive') {
    renderArchiveTab();
  } else {
    renderCurrentShiftTab();
  }
}

/* ─── TAB 1: CURRENT SHIFT ─── */
function renderCurrentShiftTab(){
  const shiftOrders = getShiftOrders();

  const validOrders = shiftOrders.filter(o => o.status !== 'ملغي');
  const grandTotal = validOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);
  const cashTotal = paymentTotal(validOrders, 'cash');
  const walletTotal = paymentTotal(validOrders, 'vodafone');
  const legacyPaymentTotal = paymentTotal(validOrders, 'legacy');

  const takeawayOrders = validOrders.filter(o => o.mode === 'takeaway');
  const takeawayTotal = takeawayOrders.reduce((s, o) => s + Number(o.total || 0), 0);
  const deliveryOrders = validOrders.filter(o => o.mode === 'delivery');
  const deliveryTotal = deliveryOrders.reduce((s, o) => s + Number(o.total || 0), 0);
  const canceledCount = shiftOrders.filter(o => o.status === 'ملغي').length;

  const shiftStartFormatted = data.currentShift && data.currentShift.startTime
    ? new Date(data.currentShift.startTime).toLocaleTimeString('ar-EG', {hour:'2-digit', minute:'2-digit', day:'numeric', month:'numeric'})
    : '—';

  const rowsHtml = shiftOrders.length ? shiftOrders.map(o => {
    const isCanceled = o.status === 'ملغي';
    const itemsPreview = (o.items || []).map(i =>
      `<div class="order-item-chip">
        <span class="chip-qty">${i.qty}×</span>
        <span class="chip-name">${esc(i.name)}</span>
        <span class="chip-price">(${money(i.price*i.qty)})</span>
        ${i.note ? `<span class="chip-note">📝 ${esc(i.note)}</span>` : ''}
      </div>`
    ).join('');

    return `
      <article class="admin-order-card ${isCanceled ? 'is-canceled' : ''}">
        <header class="admin-order-card-head">
          <div class="admin-order-identity"><b class="order-num-badge">#${esc(o.number)}</b><span class="badge ${o.mode==='delivery'?'badge-delivery':'badge-takeaway'}">${esc(o.typeLabel || o.mode)}</span><time>${esc(o.date || (o.timestamp ? new Date(o.timestamp).toLocaleTimeString('ar-EG') : '—'))}</time></div>
          <div class="admin-order-total"><small>الإجمالي</small><b class="order-total-cell ${isCanceled?'canceled-text':''}">${money(o.total)}</b></div>
        </header>
        <div class="admin-order-card-body">
          <section class="admin-order-customer"><strong>بيانات العميل</strong>
            ${o.customerName ? `<div class="cust-name-cell">👤 ${esc(o.customerName)}</div>` : ''}${o.phone ? `<div class="cust-phone-cell">📞 ${esc(o.phone)}</div>` : ''}${o.address ? `<div class="cust-addr-cell">📍 ${esc(o.address)}</div>` : ''}
            ${(!o.customerName && !o.phone && !o.address) ? '<span class="muted">لا توجد بيانات عميل</span>' : ''}${o.notes ? `<div class="order-general-note">💬 ${esc(o.notes)}</div>` : ''}
          </section>
          <section class="admin-order-products"><strong>الأصناف</strong><div class="order-items-grid">${itemsPreview || '<span class="muted">لا توجد أصناف</span>'}</div></section>
          <aside class="admin-order-payment"><small>طريقة الدفع</small><span class="badge badge-payment">${esc(paymentMethodLabel(o.paymentMethod))}</span>${isCanceled ? '<span class="admin-canceled-label">ملغي</span>' : ''}</aside>
        </div>
        <footer class="admin-actions-cell admin-order-actions">
          <button class="action-btn-sm edit-btn" data-act-edit="${esc(o.id)}" title="تعديل تفاصيل الأوردر">✏️ تعديل الطلب</button>
          <button class="action-btn-sm ${isCanceled?'restore-btn':'cancel-btn'}" data-act-toggle="${esc(o.id)}" title="${isCanceled?'استعادة الطلب':'إلغاء الطلب'}">${isCanceled ? '↩ استعادة' : '🚫 إلغاء'}</button>
          <button class="action-btn-sm print-btn" data-act-reprint="${esc(o.id)}" title="طباعة الفاتورة">🖨️ طباعة</button>
          <button class="action-btn-sm delete-btn" data-act-delete="${esc(o.id)}" title="حذف الأوردر نهائياً">🗑️ حذف</button>
        </footer>
      </article>
    `;
  }).join('') : `
    <div class="admin-orders-empty"><span>🧾</span><strong>لا توجد طلبات في هذه الفترة</strong><small>غيّر الفترة أو نوع الطلب لعرض سجل مختلف.</small></div>
  `;

  const html = `
    <div class="shift-manager-container manager-workbench-v2">
      <div class="admin-workbench-heading"><div><span class="admin-eyebrow">إدارة المبيعات والوردية</span><h2>مركز متابعة الطلبات</h2><p>راجع الطلبات، ابحث عنها، ونفّذ إجراءات الإدارة من بطاقة كل طلب.</p></div><div class="shift-status-tag"><span class="pulse-indicator"></span><span>الوردية مفتوحة منذ <b>${shiftStartFormatted}</b></span></div></div>
      <div class="admin-tabs-nav">
        <button class="admin-tab-btn active" id="tabCurrentShift">🟢 الوردية الحالية المفتوحة</button>
        <button class="admin-tab-btn" id="tabArchiveShift">📅 أرشيف كل الورديات والجرد الشهري (${shiftsArchive.length})</button>
      </div>

      <!-- TOP BANNER -->
      <div class="shift-top-banner admin-workbench-toolbar">
        <div><strong>إجراءات الوردية</strong><small>إقفال الوردية يحفظ التقرير ويبدأ وردية جديدة.</small></div>
        <div class="shift-header-actions">
          <button class="shift-act-btn shift-new-btn" id="newShiftBtn" title="تقفيل الوردية وأرشفتها في بيانات التطبيق وبدء وردية جديدة">
            🔄 تقفيل وأرشفة وبدء وردية جديدة
          </button>
          <button class="shift-act-btn shift-print-btn" id="printShiftReportBtn" title="طباعة تقرير تفصيلي بالوردية">
            🖨️ طباعة تقرير الوردية (Z-Report)
          </button>
          <button class="shift-act-btn shift-lock-btn" id="lockManagerBtn" title="قفل الخروج فوراً">
            🔒 قفل وخروج
          </button>
        </div>
      </div>

      <div class="admin-section-label"><span>ملخص الأداء</span><small>إجماليات الطلبات غير الملغاة</small></div>
      <div class="shift-stats-grid">
        <div class="shift-kpi-card kpi-total">
          <span class="kpi-title">إجمالي مبيعات الوردية</span>
          <b class="kpi-value">${money(grandTotal)}</b>
          <span class="kpi-sub">${validOrders.length} طلب مكتمل ${canceledCount ? `(${canceledCount} ملغي)` : ''}</span>
        </div>
        <div class="shift-kpi-card kpi-cash">
          <span class="kpi-title">💵 النقدية (الكاش)</span>
          <b class="kpi-value">${money(cashTotal)}</b>
          <span class="kpi-sub">الموجود بالدرج نقداً</span>
        </div>
        <div class="shift-kpi-card kpi-wallet">
          <span class="kpi-title">📱 فودافون كاش</span>
          <b class="kpi-value">${money(walletTotal)}</b>
          <span class="kpi-sub">المدفوعات عبر فودافون كاش</span>
        </div>
        ${legacyPaymentTotal > 0 ? `<div class="shift-kpi-card kpi-card"><span class="kpi-title">مدفوعات سابقة</span><b class="kpi-value">${money(legacyPaymentTotal)}</b><span class="kpi-sub">عمليات مسجلة بطريقة قديمة</span></div>` : ''}
        <div class="shift-kpi-card kpi-takeaway">
          <span class="kpi-title">🛍️ تيك أواي</span>
          <b class="kpi-value">${money(takeawayTotal)}</b>
          <span class="kpi-sub">${takeawayOrders.length} أوردر تيك أواي</span>
        </div>
        <div class="shift-kpi-card kpi-delivery">
          <span class="kpi-title">🛵 دليفري</span>
          <b class="kpi-value">${money(deliveryTotal)}</b>
          <span class="kpi-sub">${deliveryOrders.length} أوردر دليفري</span>
        </div>
      </div>

      <section class="admin-orders-workspace"><div class="admin-section-label"><span>سجل الطلبات</span><small>استخدم الفلاتر أو البحث ثم اختر الإجراء المناسب</small></div><div class="shift-filter-bar admin-filter-panel">
        <div class="filter-group">
          <label>النطاق:</label>
          <div class="pill-group">
            <button class="filter-pill ${shiftFilterRange==='shift'?'active':''}" data-range="shift">الوردية الحالية</button>
            <button class="filter-pill ${shiftFilterRange==='today'?'active':''}" data-range="today">اليوم</button>
            <button class="filter-pill ${shiftFilterRange==='all'?'active':''}" data-range="all">كل الأوردرات</button>
          </div>
        </div>

        <div class="filter-group">
          <label>نوع الطلب:</label>
          <div class="pill-group">
            <button class="filter-pill ${shiftFilterType==='all'?'active':''}" data-type="all">الكل</button>
            <button class="filter-pill ${shiftFilterType==='takeaway'?'active':''}" data-type="takeaway">🛍 تيك أواي</button>
            <button class="filter-pill ${shiftFilterType==='delivery'?'active':''}" data-type="delivery">🛵 دليفري</button>
          </div>
        </div>

        <div class="filter-group">
          <label>الدفع:</label>
          <select id="shiftPayFilter" class="filter-select">
            <option value="all" ${shiftFilterPay==='all'?'selected':''}>الكل</option>
            <option value="cash" ${shiftFilterPay==='cash'?'selected':''}>نقدي</option>
            <option value="vodafone" ${shiftFilterPay==='vodafone'?'selected':''}>فودافون كاش</option>
            ${legacyPaymentTotal > 0 ? `<option value="legacy" ${shiftFilterPay==='legacy'?'selected':''}>مدفوعات سابقة</option>` : ''}
          </select>
        </div>

        <div class="filter-search-wrap">
          <input type="text" id="shiftSearchInput" class="filter-search-inp" placeholder="🔍 بحث برقم الأوردر، العميل، الهاتف، أو الصنف..." value="${esc(shiftSearchText)}">
          ${shiftSearchText ? `<button id="clearShiftSearch" class="clear-search-btn">×</button>` : ''}
        </div>
      </div>

      <div class="shift-orders-section-heading admin-results-heading">
        <div>
          <strong>أوردرات ${shiftFilterRange === 'shift' ? 'الوردية الحالية' : shiftFilterRange === 'today' ? 'اليوم' : 'كل الفترات'}</strong>
          <small>استخدم البحث والفلاتر للوصول للطلب، ثم نفّذ الإجراء المطلوب مباشرة.</small>
        </div>
        <span class="shift-order-count">${shiftOrders.length} طلب</span>
      </div>
      <div class="admin-order-list">${rowsHtml}</div></section>
    </div>
  `;

  showModal('🔐 لوحة إدارة الوردية والأوردرات', html, true);

  // Tab switching
  $('tabArchiveShift').onclick = () => { adminActiveTab = 'archive'; showShiftOrdersManager(); };

  // Filters
  $('modalBody').querySelectorAll('[data-range]').forEach(b => {
    b.onclick = () => { shiftFilterRange = b.dataset.range; renderCurrentShiftTab(); };
  });
  $('modalBody').querySelectorAll('[data-type]').forEach(b => {
    b.onclick = () => { shiftFilterType = b.dataset.type; renderCurrentShiftTab(); };
  });
  const paySel = $('shiftPayFilter');
  if(paySel) paySel.onchange = () => { shiftFilterPay = paySel.value; renderCurrentShiftTab(); };

  const sInp = $('shiftSearchInput');
  if(sInp) {
    let sTimer;
    sInp.oninput = () => {
      clearTimeout(sTimer);
      sTimer = setTimeout(() => {
        shiftSearchText = sInp.value.trim();
        renderCurrentShiftTab();
        const refreshedSearch = $('shiftSearchInput');
        if (refreshedSearch) {
          refreshedSearch.focus();
          const cursor = refreshedSearch.value.length;
          refreshedSearch.setSelectionRange(cursor, cursor);
        }
      }, 350);
    };
  }
  const clearBtn = $('clearShiftSearch');
  if(clearBtn) clearBtn.onclick = () => { shiftSearchText = ''; renderCurrentShiftTab(); };

  // Lock
  $('lockManagerBtn').onclick = () => { adminUnlocked = false; closeModal(); setStatus('تم قفل منطقة الإدارة بأمان', 'ok'); };

  // New shift: same close-and-archive action available to both cashier and manager.
  $('newShiftBtn').onclick = () => closeCurrentShiftAndStartNewShift('manager');

  // Print shift report
  $('printShiftReportBtn').onclick = async () => {
    const expenseSummary = getCurrentShiftExpenseSummary();
    const payload = {
      kind: 'shift-report',
      startTime: data.currentShift ? data.currentShift.startTime : null,
      orderCount: validOrders.length,
      grandTotal,
      expenseTotal: expenseSummary.expenseTotal,
      remaining: expenseSummary.remaining,
      khawarij: expenseSummary.khawarij,
      cashTotal,
      walletTotal,
      legacyPaymentTotal,
      takeawayCount: takeawayOrders.length,
      takeawayTotal,
      deliveryCount: deliveryOrders.length,
      deliveryTotal
    };
    try {
      const res = await window.posAPI.printJob(payload);
      if(res.success) appAlert('✅ تم إرسال تقرير تقفيل الوردية إلى الطابعة بنجاح.');
      else appAlert('⚠️ فشلت الطباعة: ' + (res.failureReason || 'تأكد من إعدادات طابعة الكاشير'));
    } catch(e) {
      appAlert('خطأ أثناء الطباعة: ' + e.message);
    }
  };

  // Action buttons
  $('modalBody').querySelectorAll('[data-act-edit]').forEach(b => b.onclick = () => beginOrderEdit(b.dataset.actEdit, 'shift'));
  $('modalBody').querySelectorAll('[data-act-toggle]').forEach(b => {
    b.onclick = async () => {
      const order = (data.orders || []).find(o => o.id === b.dataset.actToggle);
      if(!order) return;
      if(order.status === 'ملغي'){
        if(await appConfirm(`استعادة الأوردر رقم #${order.number}؟`)){
          const previousStatus = order.status;
          order.status = 'مكتمل';
          if (!await persist()) { order.status = previousStatus; return; }
          renderCurrentShiftTab();
        }
      } else {
        if(await appConfirm(`هل تريد إلغاء الأوردر رقم #${order.number}؟`)){
          const previousStatus = order.status;
          order.status = 'ملغي';
          if (!await persist()) { order.status = previousStatus; return; }
          renderCurrentShiftTab();
        }
      }
    };
  });
  $('modalBody').querySelectorAll('[data-act-delete]').forEach(b => {
    b.onclick = async () => {
      const order = (data.orders || []).find(o => o.id === b.dataset.actDelete);
      if(!order) return;
      if(!await appConfirm(`⚠️ تحذير إداري:\nهل تريد حذف الأوردر رقم #${order.number} نهائياً؟`)) return;
      const previousOrders = data.orders;
      data.orders = data.orders.filter(o => o.id !== order.id);
      if (!await persist()) { data.orders = previousOrders; return; }
      renderCurrentShiftTab();
    };
  });
  $('modalBody').querySelectorAll('[data-act-reprint]').forEach(b => {
    b.onclick = async () => {
      const order = (data.orders || []).find(o => o.id === b.dataset.actReprint);
      if(!order) return;
      const kind = order.mode === 'delivery' ? 'kitchen' : 'cashier';
      const r = await window.posAPI.printJob({...order, kind});
      appAlert(r.success ? '✅ تم إرسال الأوردر للطابعة بنجاح.' : 'تعذرت الطباعة: ' + r.failureReason);
    };
  });
}

/* ─── TAB 2: SHIFTS ARCHIVE & MONTHLY INVENTORY (الجرد الشهري والأيام السابقة) ─── */
function renderArchiveTab(){
  // Filter by month
  let list = [...shiftsArchive];
  if (archiveMonthFilter !== 'all') {
    list = list.filter(s => (s.dateIso || '').startsWith(archiveMonthFilter) || (s.startTime || '').startsWith(archiveMonthFilter));
  }

  // Calculate monthly stats
  const totalSales = list.reduce((s, sh) => s + Number(sh.grandTotal || 0), 0);
  const totalCash = list.reduce((s, sh) => s + Number(sh.cashTotal || 0), 0);
  const totalVodafone = list.reduce((s, sh) => s + archivedPaymentTotal(sh, 'vodafone'), 0);
  const totalLegacy = list.reduce((s, sh) => s + archivedLegacyPaymentTotal(sh), 0);
  const totalOrdersCount = list.reduce((s, sh) => s + Number(sh.orderCount || 0), 0);

  // Distinct months in archive for dropdown
  const months = [...new Set(shiftsArchive.map(s => (s.dateIso || s.startTime || '').slice(0, 7)).filter(Boolean))].sort().reverse();

  const monthOptions = months.map(m => `<option value="${m}" ${archiveMonthFilter===m?'selected':''}>شهر ${m}</option>`).join('');

  const archiveCardsHtml = list.length ? list.map((sh, idx) => {
    const sStart = sh.startTime ? new Date(sh.startTime).toLocaleTimeString('ar-EG', {hour:'2-digit', minute:'2-digit'}) : '—';
    const sEnd = sh.endTime ? new Date(sh.endTime).toLocaleTimeString('ar-EG', {hour:'2-digit', minute:'2-digit'}) : '—';

    return `
      <div class="archive-shift-card">
        <div class="asc-head">
          <div>
            <b class="asc-title">وردية #${sh.shiftNumber || (list.length - idx)}</b>
            <span class="asc-date">📅 ${esc(sh.date || (sh.startTime?new Date(sh.startTime).toLocaleDateString('ar-EG'):'—'))}</span>
          </div>
          <div class="asc-time">${sStart} إلى ${sEnd}</div>
        </div>

        <div class="asc-metrics">
          <div class="asc-metric"><span>المبيعات:</span><b style="color:#7c4a00">${money(sh.grandTotal)}</b></div>
          <div class="asc-metric"><span>الكاش:</span><b style="color:#0f674e">${money(sh.cashTotal)}</b></div>
          <div class="asc-metric"><span>فودافون كاش:</span><b>${money(archivedPaymentTotal(sh, 'vodafone'))}</b></div>
          ${archivedLegacyPaymentTotal(sh) > 0 ? `<div class="asc-metric"><span>مدفوعات سابقة:</span><b>${money(archivedLegacyPaymentTotal(sh))}</b></div>` : ''}
          <div class="asc-metric"><span>الفواتير:</span><b>${sh.orderCount || (sh.orders||[]).length}</b></div>
        </div>

        <div class="asc-actions">
          <button class="action-btn-sm edit-btn" data-view-shift="${sh.id}">👁️ عرض وتعديل فواتير الوردية (${(sh.orders||[]).length})</button>
          <button class="action-btn-sm print-btn" data-print-shift="${sh.id}">🖨️ طباعة تقرير</button>
          <button class="action-btn-sm delete-btn" data-del-shift="${sh.id}">🗑️ حذف من الأرشيف</button>
        </div>
      </div>
    `;
  }).join('') : `
    <div class="empty-archive-box">
      لا توجد ورديات مؤرشفة حتى الآن أو للشهر المختار.<br>
      (عند الضغط على "تقفيل وأرشفة وردية" في الوردية الحالية، ستظهر هنا فوراً ومحفوظة في بيانات التطبيق).
    </div>
  `;

  const html = `
    <div class="shift-manager-container">
      <!-- MAIN TABS HEADER -->
      <div class="admin-tabs-nav">
        <button class="admin-tab-btn" id="tabCurrentShift">🟢 الوردية الحالية المفتوحة</button>
        <button class="admin-tab-btn active" id="tabArchiveShift">📅 أرشيف كل الورديات والجرد الشهري (${shiftsArchive.length})</button>
      </div>

      <!-- INVENTORY HERO BANNER -->
      <div class="inventory-hero-banner">
        <div class="ihb-title-group">
          <h3>📦 مركز الجرد وحسابات الورديات الشهرية</h3>
          <p>جميع الورديات والأيام محفوظة محليًا في ملف <b>"shifts-archive.json"</b> داخل مجلد بيانات التطبيق ويمكنك مراجعتها وحذف الأيام الماضية بعد الجرد.</p>
        </div>
        <div class="ihb-actions">
          <button class="ihb-btn open-file-btn" id="openShiftsFileBtn" title="فتح مجلد بيانات التطبيق في نظام Windows">
            📂 فتح مكان ملف الورديات
          </button>
          <button class="ihb-btn purge-btn" id="purgeShiftsBtn" title="حذف الأيام الماضية أثناء الجرد الشهري">
            🗑️ حذف الأيام الماضية بعد الجرد
          </button>
        </div>
      </div>

      <!-- MONTHLY TOTALS OVERVIEW -->
      <div class="monthly-kpis-grid">
        <div class="shift-kpi-card kpi-total">
          <span class="kpi-title">إجمالي مبيعات الفترة</span>
          <b class="kpi-value">${money(totalSales)}</b>
          <span class="kpi-sub">${list.length} وردية مسجلة</span>
        </div>
        <div class="shift-kpi-card kpi-cash">
          <span class="kpi-title">💵 إجمالي الكاش</span>
          <b class="kpi-value">${money(totalCash)}</b>
          <span class="kpi-sub">المتحصل نقداً</span>
        </div>
        <div class="shift-kpi-card kpi-wallet">
          <span class="kpi-title">📱 إجمالي فودافون كاش</span>
          <b class="kpi-value">${money(totalVodafone)}</b>
          <span class="kpi-sub">المدفوعات عبر فودافون كاش</span>
        </div>
        ${totalLegacy > 0 ? `<div class="shift-kpi-card kpi-card"><span class="kpi-title">مدفوعات سابقة</span><b class="kpi-value">${money(totalLegacy)}</b><span class="kpi-sub">مسجلة قبل تحديث طرق الدفع</span></div>` : ''}
        <div class="shift-kpi-card kpi-takeaway">
          <span class="kpi-title">🧾 إجمالي الفواتير</span>
          <b class="kpi-value">${totalOrdersCount}</b>
          <span class="kpi-sub">فاتورة مسجلة بالأرشيف</span>
        </div>
      </div>

      <!-- MONTH FILTER BAR -->
      <div class="archive-filter-row">
        <div style="display:flex;align-items:center;gap:10px">
          <label style="font-weight:800;color:#52656b">تصفية حسب الشهر:</label>
          <select id="archiveMonthSelect" class="filter-select" style="min-width:180px">
            <option value="all">كل الأشهر المسجلة</option>
            ${monthOptions}
          </select>
        </div>
        <span class="muted" style="margin-right:auto">${list.length} وردية معروضة</span>
      </div>

      <!-- SHIFTS CARDS LIST -->
      <div class="archive-cards-list">
        ${archiveCardsHtml}
      </div>

      <div class="modal-actions" style="margin-top:16px;justify-content:flex-end">
        <button class="secondary" id="closeArchiveModalBtn">إغلاق</button>
      </div>
    </div>
  `;

  showModal('📅 أرشيف الورديات والجرد الشهري (محمي بالرقم السري)', html, true);

  // Tab switching
  $('tabCurrentShift').onclick = () => { adminActiveTab = 'current'; showShiftOrdersManager(); };

  // Month filter change
  $('archiveMonthSelect').onchange = e => {
    archiveMonthFilter = e.target.value;
    renderArchiveTab();
  };

  // Open file in OS
  $('openShiftsFileBtn').onclick = async () => {
    try {
      await window.posAPI.openShiftsFolder();
      appAlert('📂 تم فتح مجلد بيانات التطبيق المحتوي على ملف "shifts-archive.json" بنجاح.');
    } catch(e) {
      appAlert('تعذر فتح المجلد: ' + e.message);
    }
  };

  // Purge / Clean past days after monthly inventory
  $('purgeShiftsBtn').onclick = () => openPurgeModal();

  // Close modal
  $('closeArchiveModalBtn').onclick = closeModal;

  // View orders of specific archived shift
  $('modalBody').querySelectorAll('[data-view-shift]').forEach(b => {
    b.onclick = () => openArchivedShiftOrders(b.dataset.viewShift);
  });

  // Print report of archived shift
  $('modalBody').querySelectorAll('[data-print-shift]').forEach(b => {
    b.onclick = async () => {
      const sh = shiftsArchive.find(x => x.id === b.dataset.printShift);
      if(!sh) return;
      const archivedOrders = sh.orders || [];
      const validArchivedOrders = archivedOrders.filter(order => order.status !== 'ملغي');
      const archivedItems = new Map();
      validArchivedOrders.forEach(order => (order.items || []).forEach(item => {
        const name = String(item.name || '').trim();
        if (!name) return;
        const row = archivedItems.get(name) || {name, qty: 0, total: 0};
        const qty = Number(item.qty) || 0;
        row.qty += qty;
        row.total += (Number(item.price) || 0) * qty;
        archivedItems.set(name, row);
      }));
      const takeawayOrders = validArchivedOrders.filter(order => order.mode === 'takeaway');
      const deliveryOrders = validArchivedOrders.filter(order => order.mode === 'delivery');
      const archivedGrandTotal = validArchivedOrders.reduce((sum, order) => sum + Number(order.total || 0), 0);
      const archivedExpenseTotal = Array.isArray(sh.expenses)
        ? sh.expenses.reduce((sum, expense) => sum + Math.max(0, Number(expense.amount) || 0), 0)
        : Number(sh.expenseTotal) || 0;
      const payload = {
        kind: 'shift-report',
        shiftNumber: sh.shiftNumber,
        startTime: sh.startTime,
        endTime: sh.endTime,
        orderCount: validArchivedOrders.length,
        grandTotal: archivedGrandTotal,
        expenseTotal: archivedExpenseTotal,
        remaining: Math.max(0, archivedGrandTotal - archivedExpenseTotal),
        khawarij: Math.max(0, archivedExpenseTotal - archivedGrandTotal),
        cashTotal: paymentTotal(validArchivedOrders, 'cash'),
        walletTotal: paymentTotal(validArchivedOrders, 'vodafone'),
        legacyPaymentTotal: paymentTotal(validArchivedOrders, 'legacy'),
        takeawayCount: takeawayOrders.length,
        takeawayTotal: takeawayOrders.reduce((sum, order) => sum + Number(order.total || 0), 0),
        deliveryCount: deliveryOrders.length,
        deliveryTotal: deliveryOrders.reduce((sum, order) => sum + Number(order.total || 0), 0)
      };
      try {
        const reportResult = await window.posAPI.printJob(payload);
        if (!reportResult.success) throw new Error(reportResult.failureReason || 'فشلت طباعة تقرير الوردية');
        const items = [...archivedItems.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
        const itemsResult = await window.posAPI.printJob({
          kind: 'shift-items-report', items,
          grandTotal: items.reduce((sum, item) => sum + item.total, 0)
        });
        if (!itemsResult.success) throw new Error(itemsResult.failureReason || 'فشلت طباعة تقرير المنتجات');
        await appAlert('تمت طباعة تقرير الوردية وتفاصيل المنتجات المباعة.');
      } catch (error) {
        await appAlert('تعذرت طباعة تقرير الأرشيف كاملًا: ' + error.message);
      }
    };
  });

  // Delete single shift from archive
  $('modalBody').querySelectorAll('[data-del-shift]').forEach(b => {
    b.onclick = async () => {
      const sh = shiftsArchive.find(x => x.id === b.dataset.delShift);
      if(!sh) return;
      if(!await appConfirm(`هل تريد بالتأكيد حذف الوردية المؤرخة بـ "${sh.date}" نهائياً من ملف بيانات التطبيق؟`)) return;
      const previousArchive = shiftsArchive;
      shiftsArchive = shiftsArchive.filter(x => x.id !== sh.id);
      try {
        await window.posAPI.saveShifts(shiftsArchive);
      } catch (error) {
        shiftsArchive = previousArchive;
        appAlert('تعذر حفظ حذف الوردية: ' + error.message);
        return;
      }
      appAlert('✅ تم حذف الوردية من الأرشيف.');
      renderArchiveTab();
    };
  });
}

/* ─── MODAL TO VIEW ALL ORDERS OF AN ARCHIVED SHIFT ─── */
function openArchivedShiftOrders(shiftId){
  const sh = shiftsArchive.find(x => x.id === shiftId);
  if(!sh) return;

  const orders = sh.orders || [];
  const rows = orders.map(o => {
    const isCanceled = o.status === 'ملغي';
    const itemsPreview = (o.items || []).map(i =>
      `<span class="order-item-chip">${i.qty}× ${esc(i.name)} (${money(i.price*i.qty)})</span>`
    ).join(' ');

    return `
      <tr class="${isCanceled ? 'row-canceled' : ''}">
        <td data-label="رقم الطلب"><b class="order-num-badge">#${esc(o.number)}</b></td>
        <td data-label="الوقت والنوع">
          <div>${esc(o.date || '')}</div>
          <span class="badge ${o.mode==='delivery'?'badge-delivery':'badge-takeaway'}">${esc(o.typeLabel || o.mode)}</span>
        </td>
        <td data-label="العميل">
          <b>${esc(o.customerName || '—')}</b>
          ${o.phone ? `<div style="font-size:11px;color:#176a5f">${esc(o.phone)}</div>` : ''}
        </td>
        <td data-label="الأصناف" style="max-width:320px">${itemsPreview}</td>
        <td data-label="طريقة الدفع"><span class="badge badge-payment">${esc(paymentMethodLabel(o.paymentMethod))}</span></td>
        <td data-label="الإجمالي"><b class="${isCanceled?'canceled-text':'order-total-cell'}">${money(o.total)}</b></td>
        <td data-label="الإجراءات">
          <button class="action-btn-sm print-btn" data-reprint-archived="${o.id}">🖨️ طباعة</button>
          <button class="action-btn-sm delete-btn" data-del-archived-order="${o.id}">🗑️ حذف</button>
        </td>
      </tr>
    `;
  }).join('') || '<tr><td colspan="7" class="empty-table-msg">لا توجد فواتير مسجلة في هذه الوردية.</td></tr>';

  const html = `
    <div class="archived-orders-viewer">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
        <div>
          <h3 style="color:#183e46;margin:0">فواتير وردية #${sh.shiftNumber || ''} — تاريخ: ${esc(sh.date)}</h3>
          <small class="muted">${orders.length} فاتورة مسجلة | إجمالي المبيعات: ${money(sh.grandTotal)} | الكاش: ${money(sh.cashTotal)}</small>
        </div>
        <button class="secondary" id="backToArchiveBtn">رجوع للأرشيف والجرد</button>
      </div>

      <div class="table-wrap shift-table-wrap" style="max-height:55vh">
        <table class="shift-orders-table">
          <thead>
            <tr>
              <th style="width:75px">رقم</th>
              <th style="width:110px">الوقت والنوع</th>
              <th style="width:140px">العميل</th>
              <th>الأصناف المطلوبة</th>
              <th style="width:85px">الدفع</th>
              <th style="width:95px">الإجمالي</th>
              <th style="width:120px">إجراءات</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>
    </div>
  `;

  showModal(`فواتير وردية ${esc(sh.date)}`, html, true);

  $('backToArchiveBtn').onclick = () => renderArchiveTab();

  $('modalBody').querySelectorAll('[data-reprint-archived]').forEach(b => {
    b.onclick = async () => {
      const ord = orders.find(x => x.id === b.dataset.reprintArchived);
      if(!ord) return;
      const kind = ord.mode === 'delivery' ? 'kitchen' : 'cashier';
      const r = await window.posAPI.printJob({...ord, kind});
      appAlert(r.success ? '✅ تم إرسال الفاتورة للطابعة.' : 'فشلت الطباعة: ' + r.failureReason);
    };
  });

  $('modalBody').querySelectorAll('[data-del-archived-order]').forEach(b => {
    b.onclick = async () => {
      const ordId = b.dataset.delArchivedOrder;
      if(!await appConfirm('هل تريد حذف هذه الفاتورة نهائياً من الوردية؟')) return;
      const previousArchive = JSON.parse(JSON.stringify(shiftsArchive));
      sh.orders = (sh.orders || []).filter(x => x.id !== ordId);
      recalculateArchivedShift(sh);
      try {
        await window.posAPI.saveShifts(shiftsArchive);
      } catch (error) {
        shiftsArchive = previousArchive;
        appAlert('تعذر حفظ حذف الفاتورة: ' + error.message);
        openArchivedShiftOrders(shiftId);
        return;
      }
      openArchivedShiftOrders(shiftId);
    };
  });
}

/* ─── MODAL TO PURGE PAST DAYS AFTER MONTHLY INVENTORY ─── */
function openPurgeModal(){
  const months = [...new Set(shiftsArchive.map(s => (s.dateIso || s.startTime || '').slice(0, 7)).filter(Boolean))].sort().reverse();
  const mOptions = months.map(m => `<option value="${m}">ورديات شهر ${m}</option>`).join('');

  const html = `
    <div style="max-width:500px;margin:0 auto">
      <div style="text-align:center;margin-bottom:16px">
        <span style="font-size:36px">🗑️</span>
        <h3 style="color:#a12620;margin:6px 0">حذف الأيام الماضية أثناء الجرد الشهري</h3>
        <p class="muted" style="font-size:12.5px">
          هذا الخيار يسمح للمدير بحذف الورديات القديمة من بيانات التطبيق بعد الانتهاء من حسابات وجرد الشهر.
        </p>
      </div>

      <div class="form-field full" style="margin-bottom:14px">
        <label>اختر الفترة المطلوب حذفها بعد الجرد:</label>
        <select id="purgeTargetSelect" style="padding:10px">
          ${mOptions || '<option value="">لا توجد أشهر سابقة</option>'}
          <option value="all">⚠️ حذف كل الورديات المؤرشفة بالكامل</option>
        </select>
      </div>

      <div style="background:#2a1010;border:1px solid #7f1d1d;padding:12px;border-radius:10px;margin-bottom:20px;font-size:12px;color:#fca5a5">
        ⚠️ تحذير: سيتم حذف بيانات الورديات المحددة نهائياً من ملف "shifts-archive.json". تأكد أنك قمت بنسخ أو جرد الأرقام المطلوبة.
      </div>

      <div class="modal-actions" style="justify-content:center">
        <button class="primary" id="confirmPurgeBtn" style="background:#dc2626;border-color:#ef4444">تأكيد حذف الفترة المحددة</button>
        <button class="secondary" id="cancelPurgeBtn">إلغاء</button>
      </div>
    </div>
  `;

  showModal('🗑️ تصفية الأيام بعد الجرد الشهري', html);

  $('cancelPurgeBtn').onclick = () => renderArchiveTab();

  $('confirmPurgeBtn').onclick = async () => {
    const val = $('purgeTargetSelect').value;
    if(!val) return;
    if(!await appConfirm('تأكيد نهائي: هل أنت متأكد من حذف هذه الورديات نهائياً بعد الجرد؟')) return;

    const previousArchive = shiftsArchive;
    if (val === 'all') {
      shiftsArchive = [];
    } else {
      shiftsArchive = shiftsArchive.filter(s => !(s.dateIso || s.startTime || '').startsWith(val));
    }

    try {
      await window.posAPI.saveShifts(shiftsArchive);
    } catch (error) {
      shiftsArchive = previousArchive;
      appAlert('تعذر حفظ حذف الورديات: ' + error.message);
      renderArchiveTab();
      return;
    }
    appAlert('✅ تم تصفية وحذف الورديات المحددة من بيانات التطبيق بنجاح.');
    renderArchiveTab();
  };
}

/* ════════════════════════════════════════════
   EDIT ORDER MODAL (Allow Admin to Modify Anything)
════════════════════════════════════════════ */
function _legacyOpenEditOrderModal(orderId, returnToDelivery = false){
  const order = (data.orders || []).find(o => o.id === orderId);
  if(!order) return;
  const originalOrder = JSON.parse(JSON.stringify(order));

  const originalItems = JSON.parse(JSON.stringify(order.items || []));
  let editItems = JSON.parse(JSON.stringify(order.items || []));
  const activeProducts = (data.products || []).filter(p => p.active !== false);
  const availableCategories = [...new Set(activeProducts.map(p => p.category).filter(Boolean))];
  const firstItemId = String(editItems[0] && editItems[0].id || '');
  const firstItemProduct = activeProducts.find(p => firstItemId === String(p.id) || firstItemId.startsWith(String(p.id) + '_'));
  let selectedAddCategory = firstItemProduct && firstItemProduct.category || availableCategories[0] || '';

  function renderEditor(){
    const fieldValue = (id, fallback = '') => $(id) ? $(id).value : fallback;
    const customerName = fieldValue('editCustName', order.customerName || '');
    const phone = fieldValue('editPhone', order.phone || '');
    const address = fieldValue('editAddress', order.address || '');
    const orderNotes = fieldValue('editNotes', order.notes || '');
    const arrivalTime = fieldValue('editArrivalTime', order.arrivalTime || '');
    const selectedPaymentValue = fieldValue('editPaymentMethod', normalizePaymentMethod(order.paymentMethod));
    const paymentMethod = selectedPaymentValue === LEGACY_PAYMENT_OPTION
      ? normalizePaymentMethod(order.paymentMethod)
      : selectedPaymentValue;
    const selectedAddProductId = fieldValue('addNewItemSelect', '');
    const selectedAddProduct = activeProducts.find(product => String(product.id) === String(selectedAddProductId));
    const addPriceValue = fieldValue('addNewItemPrice', selectedAddProduct ? String(selectedAddProduct.price) : '');
    const subtotal = editItems.reduce((s, i) => s + (Number(i.price)||0) * (Number(i.qty)||1), 0);
    const deliveryFeeValue = fieldValue('editDeliveryFee', String(order.deliveryFee || 0));
    const fee = order.mode === 'delivery' ? Math.max(0, parseLocalizedNumber(deliveryFeeValue) || 0) : 0;
    const total = subtotal + fee;

    const itemsRows = editItems.map((item, idx) => `
      <article class="edit-item-row edit-item-card" data-idx="${idx}">
        <div class="eir-col-name edit-item-card-name"><span class="edit-item-index">${idx + 1}</span><b>${esc(item.name)}</b></div>
        <div class="eir-col-price">
          <label>السعر:</label>
          <input type="text" inputmode="decimal" dir="ltr" class="eir-inp-price" value="${Number(item.price)||0}" data-idx="${idx}" aria-label="سعر ${esc(item.name)}">
        </div>
        <div class="eir-col-qty">
          <label>الكمية:</label>
          <div class="eir-qty-controls">
            <button class="eir-qbtn" data-act="minus" data-idx="${idx}" aria-label="تقليل الكمية">−</button>
            <input type="text" inputmode="numeric" dir="ltr" class="eir-inp-qty" value="${Number(item.qty)||1}" data-idx="${idx}" aria-label="كمية ${esc(item.name)}">
            <button class="eir-qbtn" data-act="plus" data-idx="${idx}" aria-label="زيادة الكمية">+</button>
          </div>
        </div>
        <div class="eir-col-sub edit-item-line-total">
          <small>الإجمالي</small><b>${money((item.price||0)*(item.qty||1))}</b>
        </div>
        <div class="eir-col-note">
          <input type="text" class="eir-inp-note" placeholder="ملاحظة على الصنف (اختياري)" value="${esc(item.note||'')}" data-idx="${idx}">
        </div>
        <div class="eir-col-del">
          <button class="eir-del-btn" data-del-idx="${idx}" title="حذف هذا الصنف من الأوردر" aria-label="حذف ${esc(item.name)}">🗑 حذف</button>
        </div>
      </article>
    `).join('') || '<div class="empty-items-box">لا توجد أصناف في هذا الأوردر، أضف صنفًا أدناه!</div>';

    const categoryOptions = availableCategories.map(category =>
      `<option value="${esc(category)}" ${category === selectedAddCategory ? 'selected' : ''}>${esc(category)}</option>`
    ).join('');
    const categoryProducts = activeProducts.filter(p => p.category === selectedAddCategory);
    const categoryProductOptions = categoryProducts.map(p =>
      `<option value="${esc(p.id)}" data-name="${esc(p.name)}" data-price="${p.price}" ${String(p.id) === String(selectedAddProductId) ? 'selected' : ''}>${esc(p.name)} — (${money(p.price)})</option>`
    ).join('');

    const html = `
      <div class="order-editor-wrap order-editor-v2">
        <header class="edit-order-hero">
          <div class="edit-order-title"><span class="edit-order-icon">✏️</span><div><small>تعديل بيانات الطلب</small><h3>أوردر #${esc(order.number)}</h3></div></div>
          <div class="edit-order-meta"><span class="badge ${order.mode==='delivery'?'badge-delivery':'badge-takeaway'}">${esc(order.typeLabel || order.mode)}</span><span>${esc(order.date || '')}</span><b>المطلوب <i id="heroTotal">${money(total)}</i></b></div>
        </header>

        <div class="edit-workspace-grid">
          <main class="edit-main-column">
            <section class="edit-panel edit-current-panel">
              <div class="edit-panel-heading"><div><span class="edit-step">١</span><div><h4>الأصناف في الطلب</h4><small>عدّل السعر أو الكمية، أو احذف الصنف.</small></div></div><span class="items-count-badge">${editItems.length} صنف</span></div>
              <div class="editor-items-container" id="editorItemsList">${itemsRows}</div>
            </section>

            <section class="edit-panel edit-add-panel add-item-to-order-box">
              <div class="edit-panel-heading"><div><span class="edit-step edit-step-green">٢</span><div><h4>أضف صنفًا جديدًا</h4><small>حدّد القسم أولًا لعرض أصنافه وحدها.</small></div></div></div>
              <div class="add-item-controls">
                <label class="edit-control-field"><span>القسم</span><select id="addItemCategorySelect" class="add-category-select" aria-label="قسم الصنف">${categoryOptions || '<option value="">لا توجد أقسام</option>'}</select></label>
                <label class="edit-control-field edit-product-choice"><span>الصنف</span><select id="addNewItemSelect" class="add-select"><option value="">اختر الصنف</option>${categoryProductOptions}</select></label>
                <label class="edit-control-field edit-add-price"><span>السعر ${selectedAddCategory === 'سايب' ? '(قابل للتعديل)' : ''}</span><input type="text" inputmode="decimal" dir="ltr" id="addNewItemPrice" class="add-price" value="${esc(addPriceValue)}" placeholder="${selectedAddCategory === 'سايب' ? 'سعر افتراضي قابل للتغيير' : 'يظهر بعد اختيار الصنف'}" ${selectedAddProduct ? '' : 'disabled'} ${selectedAddCategory === 'سايب' ? '' : 'readonly'}></label>
                <label class="edit-control-field edit-add-qty"><span>الكمية</span><input type="text" inputmode="numeric" dir="ltr" id="addNewItemQty" class="add-qty" value="${esc(fieldValue('addNewItemQty', '1'))}"></label>
                <label class="edit-control-field edit-add-note"><span>ملاحظة (اختياري)</span><input type="text" id="addNewItemNote" class="add-note" value="${esc(fieldValue('addNewItemNote', ''))}" placeholder="مثال: بدون بصل"></label>
                <button class="primary add-item-btn" id="confirmAddItemBtn">＋ إضافة للطلب</button>
              </div>
            </section>
          </main>

          <aside class="edit-side-column">
            <section class="edit-panel edit-customer-panel">
              <div class="edit-panel-heading"><div><span class="edit-step edit-step-blue">٣</span><div><h4>بيانات العميل</h4><small>تظهر على الفاتورة عند الحاجة.</small></div></div></div>
              <div class="edit-customer-fields">
                <label class="edit-control-field"><span>اسم العميل</span><input id="editCustName" value="${esc(customerName)}" placeholder="اسم العميل"></label>
                <label class="edit-control-field"><span>رقم الهاتف</span><input id="editPhone" inputmode="tel" value="${esc(phone)}" placeholder="رقم الهاتف"></label>
                <label class="edit-control-field edit-field-wide"><span>العنوان</span><input id="editAddress" value="${esc(address)}" placeholder="عنوان التوصيل"></label>
                <label class="edit-control-field edit-field-wide"><span>ملاحظات الطلب</span><textarea id="editNotes" rows="2" placeholder="أي تفاصيل إضافية">${esc(orderNotes)}</textarea></label>
                ${order.mode === 'delivery' ? `<label class="edit-control-field"><span>تايم</span>${time12PickerMarkup('editArrivalTime', arrivalTime)}</label>` : ''}
              </div>
            </section>

            <section class="edit-panel edit-payment-panel">
              <div class="edit-panel-heading"><div><span class="edit-step edit-step-gold">٤</span><div><h4>الدفع والتوصيل</h4><small>راجع طريقة الدفع ومصاريف التوصيل.</small></div></div></div>
              <div class="edit-payment-fields">
                <label class="edit-control-field"><span>طريقة الدفع</span><select id="editPaymentMethod">${paymentOptionsHtml(paymentMethod)}</select></label>
                <label class="edit-control-field"><span>مصاريف التوصيل (ج.م)</span><input id="editDeliveryFee" type="text" inputmode="decimal" dir="ltr" value="${esc(deliveryFeeValue)}" ${order.mode === 'delivery' ? '' : 'disabled'}></label>
              </div>
            </section>

            <section class="editor-totals-preview edit-bill-card">
              <div class="edit-bill-title"><span>🧮</span><strong>ملخص الحساب</strong></div>
              <div><span>إجمالي الأصناف</span><b id="prevSubtotal">${money(subtotal)}</b></div>
              <div><span>مصاريف التوصيل</span><b id="prevFee">${money(fee)}</b></div>
              <div class="grand-prev"><span>المطلوب النهائي</span><b id="prevTotal">${money(total)}</b></div>
            </section>
          </aside>
        </div>

        <div class="modal-actions edit-sticky-actions">
          <button class="primary" id="saveOrderEditsBtn">💾 حفظ التعديلات وتحديث الحسابات</button>
          <button id="cancelEditOrderBtn">إلغاء والعودة للطلبات</button>
        </div>
      </div>
    `;

    showModal(`✏️ تعديل الأوردر #${esc(order.number)}`, html, true);
    bindTime12Pickers($('modalBody'));

    const refreshEditorTotals = () => {
      const currentSubtotal = editItems.reduce((sum, item) => sum + (Number(item.price)||0) * (Number(item.qty)||1), 0);
      const currentFee = order.mode === 'delivery' ? Math.max(0, parseLocalizedNumber($('editDeliveryFee').value) || 0) : 0;
      $('prevSubtotal').textContent = money(currentSubtotal);
      $('prevFee').textContent = money(currentFee);
      $('prevTotal').textContent = money(currentSubtotal + currentFee);
      $('heroTotal').textContent = money(currentSubtotal + currentFee);
    };
    $('editDeliveryFee').oninput = refreshEditorTotals;

    $('addItemCategorySelect').onchange = () => {
      selectedAddCategory = $('addItemCategorySelect').value;
      const productSelect = $('addNewItemSelect');
      const productsInCategory = activeProducts.filter(p => p.category === selectedAddCategory);
      productSelect.innerHTML = '<option value="">-- اختر صنفًا --</option>' + productsInCategory.map(p =>
        `<option value="${esc(p.id)}" data-name="${esc(p.name)}" data-price="${p.price}">${esc(p.name)} — (${money(p.price)})</option>`
      ).join('');
      productSelect.disabled = productsInCategory.length === 0;
      $('addNewItemPrice').value = '';
      $('addNewItemPrice').disabled = true;
      $('addNewItemPrice').readOnly = selectedAddCategory !== 'سايب';
    };

    $('addNewItemSelect').onchange = () => {
      const selectedOption = $('addNewItemSelect').selectedOptions[0];
      const priceInput = $('addNewItemPrice');
      if (!selectedOption || !selectedOption.value) {
        priceInput.value = '';
        priceInput.disabled = true;
        return;
      }
      priceInput.value = selectedOption.dataset.price || '';
      priceInput.disabled = false;
      priceInput.readOnly = selectedAddCategory !== 'سايب';
    };

    $('modalBody').querySelectorAll('.eir-inp-price').forEach(inp => {
      inp.onchange = () => {
        const idx = Number(inp.dataset.idx);
        editItems[idx].price = Math.max(0, parseLocalizedNumber(inp.value)||0);
        renderEditor();
      };
    });

    $('modalBody').querySelectorAll('.eir-inp-qty').forEach(inp => {
      inp.onchange = () => {
        const idx = Number(inp.dataset.idx);
        const parsed = parseLocalizedNumber(inp.value);
        const val = Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
        editItems[idx].qty = val;
        renderEditor();
      };
    });

    $('modalBody').querySelectorAll('.eir-qbtn').forEach(b => {
      b.onclick = () => {
        const idx = Number(b.dataset.idx);
        if(b.dataset.act === 'plus') editItems[idx].qty = (Number(editItems[idx].qty)||1) + 1;
        if(b.dataset.act === 'minus') editItems[idx].qty = Math.max(1, (Number(editItems[idx].qty)||1) - 1);
        renderEditor();
      };
    });

    $('modalBody').querySelectorAll('.eir-inp-note').forEach(inp => {
      inp.onchange = () => {
        const idx = Number(inp.dataset.idx);
        editItems[idx].note = inp.value.trim();
      };
    });

    $('modalBody').querySelectorAll('.eir-del-btn').forEach(b => {
      b.onclick = () => {
        const idx = Number(b.dataset.delIdx);
        editItems.splice(idx, 1);
        renderEditor();
      };
    });

    $('confirmAddItemBtn').onclick = async () => {
      const select = $('addNewItemSelect');
      const prodId = select.value;
       if(!prodId) { await appAlert('اختر صنفاً أولاً لإضافته.'); return; }
      const prod = data.products.find(p => p.id === prodId);
      if(!prod) return;

      const parsedQty = parseLocalizedNumber($('addNewItemQty').value);
      const qty = Number.isInteger(parsedQty) && parsedQty >= 1 ? parsedQty : 1;
      const note = ($('addNewItemNote').value||'').trim();

      const isLooseProduct = String(prod.category || '').trim() === 'سايب';
      const rawPrice = $('addNewItemPrice').value.trim();
      const selectedPrice = isLooseProduct ? parseLocalizedNumber(rawPrice) : Number(prod.price);
      if (!rawPrice || !Number.isFinite(selectedPrice) || selectedPrice < 0) {
        await appAlert('راجع سعر الصنف قبل إضافته.');
        $('addNewItemPrice').focus();
        return;
      }

      editItems.push({
        id: prod.id + '_' + Date.now(),
        name: prod.name,
        price: selectedPrice,
        qty,
        note
      });

      renderEditor();
    };

    $('saveOrderEditsBtn').onclick = async () => {
      if(!editItems.length){
        return appAlert('يجب أن يحتوي الأوردر على صنف واحد على الأقل.');
      }

      const normalizeItems = items => (items || []).map(item => ({
        id: String(item.id || ''), name: String(item.name || ''),
        price: Number(item.price) || 0, qty: Number(item.qty) || 0,
        note: String(item.note || '')
      }));
      const getEditedPaymentMethod = () => $('editPaymentMethod').value === LEGACY_PAYMENT_OPTION
        ? normalizePaymentMethod(originalOrder.paymentMethod)
        : normalizePaymentMethod($('editPaymentMethod').value);
      const before = JSON.stringify({
        customerName: originalOrder.customerName || '', phone: originalOrder.phone || '',
        address: originalOrder.address || '', notes: originalOrder.notes || '',
        arrivalTime: order.mode === 'delivery' ? originalOrder.arrivalTime || '' : '', paymentMethod: normalizePaymentMethod(originalOrder.paymentMethod),
        deliveryFee: Number(originalOrder.deliveryFee) || 0, items: normalizeItems(originalOrder.items)
      });
      const after = JSON.stringify({
        customerName: $('editCustName').value.trim(), phone: $('editPhone').value.trim(),
        address: $('editAddress').value.trim(), notes: $('editNotes').value.trim(),
        arrivalTime: order.mode === 'delivery' ? $('editArrivalTime').value : '', paymentMethod: getEditedPaymentMethod(),
        deliveryFee: Math.max(0, parseLocalizedNumber($('editDeliveryFee').value) || 0),
        items: normalizeItems(editItems)
      });
      if (before === after) {
        await appAlert('لم يتم إجراء أي تغيير على الطلب، لذلك لم تتم إعادة طباعته.');
        if (returnToDelivery) showDeliveryOrdersPage();
        else showShiftOrdersManager();
        return;
      }

      order.customerName = $('editCustName').value.trim();
      order.phone = $('editPhone').value.trim();
      order.address = $('editAddress').value.trim();
      order.notes = $('editNotes').value.trim();
      order.arrivalTime = order.mode === 'delivery' ? $('editArrivalTime').value : '';
      order.paymentMethod = getEditedPaymentMethod();
      order.deliveryFee = Math.max(0, parseLocalizedNumber($('editDeliveryFee').value)||0);
      order.items = editItems;

      const newSubtotal = editItems.reduce((s, i) => s + (Number(i.price)||0)*(Number(i.qty)||1), 0);
      order.subtotal = newSubtotal;
      order.total = newSubtotal + (order.mode === 'delivery' ? order.deliveryFee : 0);

      if(await persist()){
        const itemKey = item => `${String(item.name || '').trim()}|${Number(item.price) || 0}|${String(item.note || '').trim()}`;
        const oldQuantities = new Map();
        const currentQuantities = new Map();
        originalItems.forEach(item => {
          const key = itemKey(item);
          oldQuantities.set(key, (oldQuantities.get(key) || 0) + (Number(item.qty) || 0));
        });
        editItems.forEach(item => {
          const key = itemKey(item);
          currentQuantities.set(key, (currentQuantities.get(key) || 0) + (Number(item.qty) || 0));
        });
        const additions = [];
        const removals = [];
        editItems.forEach(item => {
          const key = itemKey(item);
          const delta = (currentQuantities.get(key) || 0) - (oldQuantities.get(key) || 0);
          if (delta > 0 && !additions.some(entry => itemKey(entry) === key)) additions.push({...item, qty: delta});
        });
        originalItems.forEach(item => {
          const key = itemKey(item);
          const delta = (oldQuantities.get(key) || 0) - (currentQuantities.get(key) || 0);
          if (delta > 0 && !removals.some(entry => itemKey(entry) === key)) removals.push({...item, qty: delta});
        });
        let printMessage = '';
        try {
          const kitchenPrint = await window.posAPI.printJob({...order, kind: 'kitchen-update', additions, removals});
          if (!kitchenPrint.success) printMessage = `\nتعذرت طباعة تابع المطبخ: ${kitchenPrint.failureReason || 'تحقق من إعدادات الطابعة'}`;
        } catch (error) {
          printMessage = `\nتعذرت طباعة تابع المطبخ: ${error.message}`;
        }
        await appAlert(`تم حفظ تعديلات الأوردر #${order.number} وإرسال تفاصيله المحدثة للمطبخ.${printMessage}`);
        if (returnToDelivery) showDeliveryOrdersPage();
        else showShiftOrdersManager();
      }
    };

    $('cancelEditOrderBtn').onclick = () => returnToDelivery ? showDeliveryOrdersPage() : showShiftOrdersManager();
  }

  renderEditor();
}

/* ════════════════════════════════════════════
   TOPBAR BUTTONS BINDING
════════════════════════════════════════════ */
// 1. Cashier Shift Audit (Open to Cashier: View & Reconcile only, no PIN needed)
const cashAuditBtn = $('cashierShiftBtn');
if (cashAuditBtn) {
  cashAuditBtn.onclick = () => showCashierShiftAuditModal();
}

// 2. Admin Shift Management (Protected: Requires PIN 119627)
const shiftBtn = $('shiftOrdersBtn');
if (shiftBtn) {
  shiftBtn.onclick = () => {
    promptAdminPin(() => showShiftOrdersManager());
  };
}

const histBtn = $('historyBtn');
if (histBtn) {
  histBtn.onclick = () => {
    promptAdminPin(() => showShiftOrdersManager());
  };
}

/* Customers button in top actions */
document.querySelector('.top-actions').insertAdjacentHTML('afterbegin',
  `<button class="ghost" id="customersBtn">👥 العملاء</button>`
);
$('customersBtn').onclick = () => showCustomersModal();

function showCustomersModal(){
  const custs = (data.customers||[]).sort((a,b)=>(b.orderCount||0)-(a.orderCount||0));
  const rows = custs.map(c =>
    `<tr>
      <td>${esc(c.name||'—')}</td>
      <td>${esc(c.phone||'—')}</td>
      <td>${esc(c.address||'—')}</td>
      <td>${c.orderCount||0}</td>
      <td>${c.lastOrder ? new Date(c.lastOrder).toLocaleDateString('ar-EG') : '—'}</td>
      <td>
        <button class="small-btn" data-cust-edit="${c.id}">تعديل</button>
        <button class="small-btn danger-sm" data-cust-del="${c.id}">حذف</button>
      </td>
    </tr>`
  ).join('');
  showModal('قاعدة بيانات العملاء',`
    <div class="modal-actions">
      <button class="primary" id="addCust">+ إضافة عميل</button>
      <span class="muted" style="margin-right:auto">${custs.length} عميل مسجل</span>
    </div>
    <div class="table-wrap">
      <table><thead><tr><th>الاسم</th><th>الهاتف</th><th>العنوان</th><th>طلبات</th><th>آخر طلب</th><th>إجراء</th></tr></thead>
      <tbody>${rows||'<tr><td colspan="6" style="text-align:center;color:#64748b">لا يوجد عملاء مسجلون بعد</td></tr>'}</tbody></table>
    </div>`);
  $('addCust').onclick = () => customerForm();
  $('modalBody').querySelectorAll('[data-cust-edit]').forEach(b => b.onclick = () => customerForm(b.dataset.custEdit));
  $('modalBody').querySelectorAll('[data-cust-del]').forEach(b => b.onclick = async () => {
    if(!(await appConfirm('حذف هذا العميل؟'))) return;
    const previousCustomers = data.customers;
    data.customers = data.customers.filter(c => c.id !== b.dataset.custDel);
    if (await persist()) { rebuildCustomerSearchIndex(); showCustomersModal(); }
    else data.customers = previousCustomers;
  });
}

function customerForm(id){
  const c = id ? data.customers.find(x=>x.id===id) : {name:'',phone:'',address:''};
  showModal(id?'تعديل بيانات عميل':'إضافة عميل جديد',`
    <div class="form-grid">
      <div class="form-field full"><label>الاسم</label><input id="cName" value="${esc(c.name||'')}"></div>
      <div class="form-field"><label>رقم الهاتف</label><input id="cPhone" inputmode="tel" value="${esc(c.phone||'')}"></div>
      <div class="form-field"><label>العنوان</label><input id="cAddress" value="${esc(c.address||'')}"></div>
    </div>
    <div class="modal-actions">
      <button class="primary" id="saveCust">حفظ</button>
      <button id="cancelCust">رجوع</button>
    </div>`);
  $('saveCust').onclick = async () => {
    const name=$('cName').value.trim(), phone=$('cPhone').value.trim(), address=$('cAddress').value.trim();
    if(!name && !phone){ await appAlert('أدخل الاسم أو رقم الهاتف على الأقل.'); return; }
    const previousCustomers = JSON.parse(JSON.stringify(data.customers || []));
    if(id){
      Object.assign(data.customers.find(x=>x.id===id), {name,phone,address});
    } else {
      data.customers.push({id:'cust_'+Date.now(),name,phone,address,createdAt:new Date().toISOString(),orderCount:0});
    }
    if(await persist()) { rebuildCustomerSearchIndex(); showCustomersModal(); }
    else { data.customers = previousCustomers; rebuildCustomerSearchIndex(); }
  };
  $('cancelCust').onclick = showCustomersModal;
}

/* ════════════════════════════════════════════
   SETTINGS
════════════════════════════════════════════ */
async function openSettingsModal() {
  const printers = await window.posAPI.listPrinters();
  if (window.posAPI && typeof window.posAPI.getSecuritySettings === 'function') {
    try {
      applySecuritySettingsSnapshot(await window.posAPI.getSecuritySettings());
    } catch (_) {}
  }
  const opts = printers.map(p=>`<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('');
  if (!data.settings.printerRoutingMode) data.settings.printerRoutingMode = 'separate';
  if (!data.settings.allReceiptsPrinter) data.settings.allReceiptsPrinter = data.settings.cashierPrinter || 'XP-80C';
  showModal('إعدادات النظام',`
    <div class="notice">اكتب أو اختر اسم الطابعة كما يظهر في Windows.</div>
    <div class="form-grid">
      <div class="form-field full"><label>اسم المطعم</label><input id="sName" value="${esc(data.settings.restaurantName)}"></div>
      <div class="form-field full printer-routing-mode-field">
        <label for="sPrinterRoutingMode">توزيع الطباعة</label>
        <select id="sPrinterRoutingMode">
          <option value="separate" ${data.settings.printerRoutingMode !== 'all' ? 'selected' : ''}>كل طابعة لوظيفتها — تجهيز المطبخ للمطبخ وباقي الإيصالات للكاشير</option>
          <option value="all" ${data.settings.printerRoutingMode === 'all' ? 'selected' : ''}>طابعة واحدة لكل الإيصالات — عند تعطل إحدى الطابعتين</option>
        </select>
        <small>يمكنك تبديل اسمي الطابعتين أو توجيه كل الطباعة إلى واحدة منهما.</small>
      </div>
      <div class="form-field"><label for="sCashier">طابعة الكاشير</label><input id="sCashier" list="printerList" value="${esc(data.settings.cashierPrinter)}"></div>
      <div class="form-field"><label for="sKitchen">طابعة المطبخ — تجهيز الطلب</label><input id="sKitchen" list="printerList" value="${esc(data.settings.kitchenPrinter)}"></div>
      <div class="form-field full printer-swap-field"><button type="button" id="swapPrintersBtn">⇄ تبديل تعيين طابعة الكاشير والمطبخ</button></div>
      <div class="form-field full" id="allPrinterField"><label for="sAllReceiptsPrinter">الطابعة المستخدمة لكل الإيصالات</label><input id="sAllReceiptsPrinter" list="printerList" value="${esc(data.settings.allReceiptsPrinter)}"></div>
      <datalist id="printerList">${opts}</datalist>
      <div class="form-field"><label>مصاريف الدليفري (ج.م)</label><input id="sFee" type="text" inputmode="decimal" dir="ltr" value="${Number(data.settings.deliveryFee||0)}"></div>
      <div class="form-field"><label>العملة</label><input id="sCurrency" value="${esc(data.settings.currency||'ج.م')}"></div>
      <div class="form-field full"><label>عبارة أسفل الفاتورة</label><input id="sFooter" value="${esc(data.settings.receiptFooter||'')}"></div>
    </div>
    <section class="security-settings-panel" aria-label="كلمات السر والنظام">
      <div class="security-settings-head">
        <h3>🔐 كلمات السر والنظام</h3>
        <p>لكل كلمة سر وظيفة مختلفة كما هو موضح بالأسفل. اكتب كلمة السر الجديدة (من 1 إلى 10 أرقام) وأكدها، واترك الحقلين فارغين إذا لا تريد تغييرها.</p>
      </div>
      <div class="security-passwords-grid">${SECURITY_PASSWORD_DEFINITIONS.map(field => {
        const length = String(securitySettings[field.key] || '').length;
        return `
      <article class="security-password-card" data-security-card="${field.key}">
        <div class="security-password-info">
          <strong>${field.title}</strong>
          <p>${field.description}</p>
          <small>كلمة السر الحالية: <span class="security-current-mask" dir="ltr">${'•'.repeat(Math.min(10, length))}</span> <span class="security-current-length">(${length} أرقام)</span></small>
        </div>
        <div class="security-password-fields">
          <input type="password" id="sec_${field.key}" data-security-input="${field.key}" inputmode="numeric" maxlength="10" placeholder="كلمة السر الجديدة" autocomplete="new-password" aria-label="كلمة السر الجديدة: ${field.title}">
          <input type="password" id="sec_${field.key}_confirm" data-security-confirm="${field.key}" inputmode="numeric" maxlength="10" placeholder="تأكيد كلمة السر الجديدة" autocomplete="new-password" aria-label="تأكيد كلمة السر الجديدة: ${field.title}">
        </div>
      </article>`;
      }).join('')}
      </div>
      <div class="security-password-actions">
        <button type="button" class="primary" id="saveSecuritySettingsBtn">حفظ كلمات السر</button>
        <span id="securitySettingsStatus" class="security-settings-status" role="status"></span>
      </div>
    </section>
    <div class="modal-actions">
      <button class="primary" id="saveSettings">حفظ الإعدادات</button>
      <button id="testCashier">اختبار طابعة الكاشير</button>
      <button id="testKitchen">اختبار طابعة المطبخ</button>
      <button id="backupBtn">⬇️ تصدير نسخة احتياطية</button>
      <button id="restoreBackupBtn">⬆️ استيراد نسخة احتياطية</button>
    </div>
    <p class="muted">البيانات محفوظة محليًا على هذا الكمبيوتر.</p>`);
  const updatePrinterRoutingFields = () => {
    const useOnePrinter = $('sPrinterRoutingMode').value === 'all';
    $('sCashier').disabled = useOnePrinter;
    $('sKitchen').disabled = useOnePrinter;
    $('swapPrintersBtn').disabled = useOnePrinter;
    $('allPrinterField').hidden = !useOnePrinter;
  };
  $('sPrinterRoutingMode').onchange = updatePrinterRoutingFields;
  $('swapPrintersBtn').onclick = () => {
    const cashierPrinter = $('sCashier').value;
    $('sCashier').value = $('sKitchen').value;
    $('sKitchen').value = cashierPrinter;
  };
  updatePrinterRoutingFields();
  const securitySettingsStatus = $('securitySettingsStatus');
  const setSecurityStatus = (text, isError = false) => {
    if (!securitySettingsStatus) return;
    securitySettingsStatus.textContent = text;
    securitySettingsStatus.classList.toggle('is-error', Boolean(isError));
    securitySettingsStatus.classList.toggle('is-success', !isError && Boolean(text));
  };
  const refreshSecurityMasks = () => {
    document.querySelectorAll('[data-security-card]').forEach(card => {
      const key = card.dataset.securityCard;
      const length = String(securitySettings[key] || '').length;
      const mask = card.querySelector('.security-current-mask');
      const lengthLabel = card.querySelector('.security-current-length');
      if (mask) mask.textContent = '•'.repeat(Math.min(10, length));
      if (lengthLabel) lengthLabel.textContent = `(${length} أرقام)`;
    });
  };
  $('saveSecuritySettingsBtn').onclick = async () => {
    const updates = {};
    for (const field of SECURITY_PASSWORD_DEFINITIONS) {
      const input = document.querySelector(`[data-security-input="${field.key}"]`);
      const confirmInput = document.querySelector(`[data-security-confirm="${field.key}"]`);
      const value = normalizeSecurityPin(input ? input.value : '');
      const confirmValue = normalizeSecurityPin(confirmInput ? confirmInput.value : '');
      if (!value) continue;
      if (!isValidSecurityPin(value)) {
        setSecurityStatus(`كلمة السر «${field.title}» يجب أن تتكون من 1 إلى 10 أرقام فقط.`, true);
        if (input) input.focus();
        return;
      }
      if (value !== confirmValue) {
        setSecurityStatus(`تأكيد كلمة السر «${field.title}» غير مطابق.`, true);
        if (confirmInput) confirmInput.focus();
        return;
      }
      updates[field.key] = value;
    }
    if (!Object.keys(updates).length) {
      setSecurityStatus('لم تكتب كلمة سر جديدة. اكتب كلمة السر الجديدة وتأكيدها أولًا.', true);
      return;
    }
    const saveSecurityBtn = $('saveSecuritySettingsBtn');
    saveSecurityBtn.disabled = true;
    try {
      const result = await window.posAPI.updateSecuritySettings(updates);
      if (!result || !result.success || !result.settings) {
        setSecurityStatus('تعذر حفظ كلمات السر. حاول مرة أخرى.', true);
        return;
      }
      applySecuritySettingsSnapshot(result.settings);
      document.querySelectorAll('[data-security-input], [data-security-confirm]').forEach(input => { input.value = ''; });
      refreshSecurityMasks();
      setSecurityStatus('تم حفظ كلمات السر بنجاح، وأصبحت فعّالة فورًا.', false);
      await appAlert('تم حفظ كلمات السر الجديدة بنجاح. استخدم كلمة السر الجديدة في المرة القادمة.', {title: 'تم حفظ كلمات السر', kind: 'success'});
    } catch (error) {
      setSecurityStatus(error && error.message ? error.message : 'تعذر حفظ كلمات السر.', true);
    } finally {
      saveSecurityBtn.disabled = false;
    }
  };
  $('saveSettings').onclick = async () => {
    data.settings.restaurantName  = $('sName').value.trim()||'مطاعم الواحي';
    data.settings.cashierPrinter  = $('sCashier').value.trim();
    data.settings.kitchenPrinter  = $('sKitchen').value.trim();
    data.settings.printerRoutingMode = $('sPrinterRoutingMode').value;
    data.settings.allReceiptsPrinter = $('sAllReceiptsPrinter').value.trim() || data.settings.cashierPrinter || 'XP-80C';
    data.settings.deliveryFee     = Math.max(0, parseLocalizedNumber($('sFee').value)||0);
    data.settings.currency        = $('sCurrency').value.trim()||'ج.م';
    data.settings.receiptFooter   = $('sFooter').value.trim();
    if(await persist()){ renderCart(); closeModal(); setStatus('تم حفظ الإعدادات','ok'); }
  };
  $('testCashier').onclick = () => testPrinter('cashier');
  $('testKitchen').onclick = () => testPrinter('kitchen');
  $('backupBtn').onclick   = async () => {
    try {
      const result = await window.posAPI.exportBackup();
      if (!result.canceled) appAlert('تم تصدير نسخة احتياطية تشمل بيانات النظام وأرشيف الورديات:\n' + result.filePath);
    } catch (error) {
      appAlert('تعذر إنشاء النسخة الاحتياطية: ' + (error.message || String(error)));
    }
  };
  $('restoreBackupBtn').onclick = async () => {
    if (!(await appConfirm('سيتم استبدال بيانات هذا الكمبيوتر بمحتوى النسخة الاحتياطية. سيحفظ النظام نسخة أمان من البيانات الحالية قبل الاستيراد. هل تريد المتابعة؟'))) return;
    try {
      const result = await window.posAPI.importBackup();
      if (result.canceled) return;
      await appAlert('تم استيراد النسخة الاحتياطية بنجاح. حُفظت نسخة أمان للبيانات السابقة هنا:\n' + result.safetyCopy + '\nسيعاد تشغيل الواجهة الآن.');
      window.location.reload();
    } catch (error) {
      appAlert('تعذر استيراد النسخة الاحتياطية: ' + (error.message || String(error)));
    }
  };
}

$('settingsBtn').onclick = () => promptAdminPin(() => openSettingsModal());

async function testPrinter(kind){
  const payload = {kind,number:'TEST',date:new Date().toLocaleString('ar-EG'),typeLabel:kind==='kitchen'?'دليفري':'تيك أواي',items:[{name:'اختبار الطباعة',qty:1,price:0}],subtotal:0,deliveryFee:0,total:0,paymentMethod:'اختبار'};
  const r = await window.posAPI.printJob(payload);
  appAlert(r.success?'نجح إرسال الاختبار: '+r.printerName:'فشلت الطباعة: '+r.failureReason);
}

/* ════════════════════════════════════════════
   PRODUCTS MANAGER
════════════════════════════════════════════ */
$('productsBtn').onclick = () => renderProductManager();

function renderProductManager(){
  const rows = data.products.map(p =>
    `<tr>
      <td>${esc(p.name)}</td>
      <td>${esc(p.category)}</td>
      <td>${p.price===0?'مجاني/حسب الطلب':money(p.price)}</td>
      <td>${p.active===false?'موقوف':'نشط'}</td>
      <td>
        <button class="small-btn" data-edit="${p.id}">تعديل</button>
        <button class="small-btn" data-toggle="${p.id}">${p.active===false?'تفعيل':'إيقاف'}</button>
      </td>
    </tr>`
  ).join('');
  showModal('إدارة الأصناف',`
    <div class="notice">يمكنك تعديل أي صنف من هنا.</div>
    <div class="modal-actions">
      <button class="primary" id="addProduct">+ إضافة صنف</button>
      <button id="addCategory">+ إضافة قسم</button>
    </div>
    <div class="table-wrap">
      <table><thead><tr><th>الصنف</th><th>القسم</th><th>السعر</th><th>الحالة</th><th>إجراء</th></tr></thead>
      <tbody>${rows}</tbody></table>
    </div>`);
  $('addProduct').onclick  = () => productForm();
  $('addCategory').onclick = async () => {
    const c = await appPrompt('اكتب اسم القسم الجديد:');
    if(c && c.trim() && !data.categories.includes(c.trim())){
      data.categories.push(c.trim()); activeCategory = c.trim(); await persist(); renderCategories(); renderProducts(); renderProductManager();
    }
  };
  $('modalBody').querySelectorAll('[data-edit]').forEach(b   => b.onclick = () => productForm(b.dataset.edit));
  $('modalBody').querySelectorAll('[data-toggle]').forEach(b => b.onclick = async () => {
    const p = data.products.find(x => x.id===b.dataset.toggle);
    const previousActive = p.active;
    p.active = p.active===false ? true : false;
    if (await persist()) { renderProducts(); renderProductManager(); }
    else p.active = previousActive;
  });
}

function productForm(id){
  const defaultCategory = data.categories[0] || 'عام';
  const p = id ? data.products.find(x=>x.id===id) : {name:'',category:defaultCategory,price:defaultCategory === 'سايب' ? 10 : 0,active:true};
  const isOfferBundle = Array.isArray(p.offerComponents) && p.offerComponents.length > 0;
  showModal(id?'تعديل صنف':'إضافة صنف',`
    <div class="form-grid">
      <div class="form-field full"><label>اسم الصنف</label><input id="pName" value="${esc(p.name)}"></div>
      <div class="form-field"><label>القسم</label>
        <select id="pCategory" ${isOfferBundle ? 'disabled' : ''}>${data.categories.map(c=>`<option ${c===p.category?'selected':''}>${esc(c)}</option>`).join('')}</select>
      </div>
      <div class="form-field"><label>${isOfferBundle ? 'السعر المحسوب بالجنيه' : 'السعر بالجنيه'}</label>
        <input id="pPrice" type="text" inputmode="decimal" dir="ltr" value="${Number(p.price)||0}" ${isOfferBundle ? 'readonly' : ''}>
      </div>
    </div>
    ${isOfferBundle ? '<div class="notice">سعر الباقة يساوي مجموع أسعار مكوناتها ويتحدث تلقائيًا عند تعديل أسعار الأصناف.</div>' : ''}
    <div class="modal-actions">
      <button class="primary" id="saveProduct">حفظ الصنف</button>
      <button id="cancelProduct">رجوع</button>
    </div>`);
  $('saveProduct').onclick = async () => {
    const name=($('pName').value||'').trim(), price=parseLocalizedNumber($('pPrice').value), category=$('pCategory').value;
    if(!name||!Number.isFinite(price)||price<0){ appAlert('أدخل اسمًا وسعرًا صحيحًا.'); return; }
    if(id){
      const product = data.products.find(x=>x.id===id);
      Object.assign(product, {
        name,
        price: isOfferBundle ? product.price : price,
        category: isOfferBundle ? product.category : category
      });
    }
    else   { data.products.push({id:'p'+Date.now(),name,price,category,active:true}); }
    syncOfferPrices();
    if(await persist()){ activeCategory=data.categories[0]||''; renderCategories(); renderProducts(); renderProductManager(); }
  };
  $('pCategory').onchange = () => {
    if ($('pCategory').value === 'سايب' && Number($('pPrice').value) === 0) $('pPrice').value = '10';
  };
  $('cancelProduct').onclick = renderProductManager;
}

function getCurrentShiftExpenseSummary() {
  const shift = data.currentShift || {};
  const shiftOrders = (data.orders || []).filter(order =>
    orderBelongsToShift(order, shift) && order.status !== 'ملغي'
  );
  const expenses = Array.isArray(shift.expenses) ? shift.expenses : [];
  const shiftTotal = shiftOrders.reduce((sum, order) => sum + Math.max(0, Number(order.total) || 0), 0);
  const expenseTotal = expenses.reduce((sum, expense) => sum + Math.max(0, Number(expense.amount) || 0), 0);
  return {
    shiftTotal,
    expenseTotal,
    remaining: Math.max(0, shiftTotal - expenseTotal),
    khawarij: Math.max(0, expenseTotal - shiftTotal),
    expenses
  };
}

function showExpensesPage() {
  if (!data.currentShift) data.currentShift = {id: `shift_${Date.now()}`, startTime: new Date().toISOString(), orderCount: 0};
  if (!Array.isArray(data.currentShift.expenses)) data.currentShift.expenses = [];
  renderExpensesPage();
}

function renderExpensesPage() {
  const summary = getCurrentShiftExpenseSummary();
  const rows = summary.expenses.map(expense => `
    <tr data-expense-row="${esc(expense.id)}">
      <td><input class="expense-row-amount" type="text" inputmode="decimal" dir="ltr" value="${esc(expense.amount)}" aria-label="مبلغ المصروف"></td>
      <td><div class="expense-description-cell"><input class="expense-row-description" type="text" value="${esc(expense.description)}" aria-label="بيان المصروف"><button type="button" class="expense-remove-btn" data-remove-expense="${esc(expense.id)}" title="حذف المصروف">حذف</button></div></td>
    </tr>
  `).join('') || '<tr class="expense-empty-row"><td colspan="2">لا توجد مصاريف مسجلة في الوردية الحالية.</td></tr>';
  const html = `
    <section class="expenses-page">
      <header class="expenses-hero"><span>🧾</span><div><small>سجل مصروفات الوردية</small><h2>المصاريف</h2><p>سجّل المبلغ والبيان، وسيُحسب المتبقي والخوارج تلقائيًا.</p></div><b class="expenses-shift-badge">الوردية #${shiftsArchive.length + 1}</b></header>
      <div class="expenses-summary-grid">
        <article><span>إجمالي الوردية</span><b>${money(summary.shiftTotal)}</b></article>
        <article><span>إجمالي المصاريف</span><b>${money(summary.expenseTotal)}</b></article>
        <article class="expenses-remaining"><span>المتبقي بعد المصاريف</span><b>${money(summary.remaining)}</b></article>
        <article class="expenses-khawarij"><span>خوارج من الورديات السابقة</span><b>${money(summary.khawarij)}</b></article>
      </div>
      <section class="expenses-panel">
        <div class="expenses-panel-heading"><div><h3>إضافة مصروف</h3><p>أدخل المبلغ والبيان ثم أضفه إلى سجل الوردية.</p></div></div>
        <div class="expense-entry-grid">
          <label><span>المبلغ (${esc(data.settings.currency || 'ج.م')})</span><input id="expenseAmount" type="text" inputmode="decimal" dir="ltr" placeholder="مثال: 20"></label>
          <label><span>البيان</span><input id="expenseDescription" type="text" placeholder="مثال: شنط للمحل" maxlength="160"></label>
          <button class="primary" id="addExpenseBtn" type="button">إضافة المصروف</button>
        </div>
      </section>
      <section class="expenses-panel expenses-list-panel">
        <div class="expenses-panel-heading"><div><h3>مصروفات الوردية</h3><p>${summary.expenses.length} مصروف مسجل</p></div><b class="expenses-total-chip">${money(summary.expenseTotal)}</b></div>
        <div class="expenses-table-wrap"><table class="expenses-table"><thead><tr><th>المبلغ</th><th>البيان</th></tr></thead><tbody>${rows}</tbody></table></div>
      </section>
      <footer class="expenses-actions"><span>إذا زادت المصاريف على إجمالي المبيعات، يُسجّل الفرق كخوارج من الورديات السابقة.</span><button class="primary" id="printExpensesBtn" type="button">🖨️ طباعة ملخص الوردية والمصاريف</button></footer>
    </section>
  `;

  showModal('المصاريف', html, true);

  const addExpense = async () => {
    const amount = parseLocalizedNumber($('expenseAmount').value);
    const description = $('expenseDescription').value.trim();
    if (!Number.isFinite(amount) || amount <= 0) {
      await appAlert('أدخل مبلغًا صحيحًا أكبر من صفر.');
      $('expenseAmount').focus();
      return;
    }
    if (!description) {
      await appAlert('اكتب بيان المصروف حتى يسهل مراجعته لاحقًا.');
      $('expenseDescription').focus();
      return;
    }
    const expense = {id: `expense_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, amount, description, createdAt: new Date().toISOString()};
    data.currentShift.expenses.push(expense);
    if (!await persist()) {
      data.currentShift.expenses = data.currentShift.expenses.filter(item => item.id !== expense.id);
      return;
    }
    renderExpensesPage();
    $('expenseAmount').focus();
  };

  $('addExpenseBtn').onclick = addExpense;
  ['expenseAmount', 'expenseDescription'].forEach(id => {
    $(id).onkeydown = event => { if (event.key === 'Enter') addExpense(); };
  });

  $('modalBody').querySelectorAll('[data-expense-row]').forEach(row => {
    const id = row.dataset.expenseRow;
    const expense = data.currentShift.expenses.find(item => String(item.id) === id);
    if (!expense) return;
    const saveRow = async () => {
      const amount = parseLocalizedNumber(row.querySelector('.expense-row-amount').value);
      const description = row.querySelector('.expense-row-description').value.trim();
      if (!Number.isFinite(amount) || amount <= 0 || !description) {
        await appAlert('راجع مبلغ المصروف وبيانه؛ يجب أن يكون المبلغ أكبر من صفر والبيان غير فارغ.');
        renderExpensesPage();
        return;
      }
      const previous = {amount: expense.amount, description: expense.description};
      expense.amount = amount;
      expense.description = description;
      if (!await persist()) {
        Object.assign(expense, previous);
        return;
      }
      renderExpensesPage();
    };
    row.querySelector('.expense-row-amount').onchange = saveRow;
    row.querySelector('.expense-row-description').onchange = saveRow;
  });

  $('modalBody').querySelectorAll('[data-remove-expense]').forEach(button => {
    button.onclick = async () => {
      if (!await appConfirm('هل تريد حذف هذا المصروف من الوردية؟')) return;
      const previous = data.currentShift.expenses;
      data.currentShift.expenses = previous.filter(expense => String(expense.id) !== button.dataset.removeExpense);
      if (await persist()) renderExpensesPage();
      else data.currentShift.expenses = previous;
    };
  });

  $('printExpensesBtn').onclick = async () => {
    const current = getCurrentShiftExpenseSummary();
    try {
      const result = await window.posAPI.printJob({
        kind: 'expenses-report',
        shiftNumber: shiftsArchive.length + 1,
        startTime: data.currentShift.startTime || null,
        shiftTotal: current.shiftTotal,
        expenseTotal: current.expenseTotal,
        remaining: current.remaining,
        khawarij: current.khawarij,
        expenses: current.expenses.map(expense => ({amount: Number(expense.amount) || 0, description: String(expense.description || '')}))
      });
      if (!result.success) throw new Error(result.failureReason || 'تعذرت الطباعة');
      await appAlert(`تم إرسال ملخص الوردية والمصاريف إلى الطابعة ${result.printerName}.`, {kind: 'success'});
    } catch (error) {
      await appAlert(`تعذرت طباعة ملخص المصاريف: ${error.message}`);
    }
  };
}

function bindStartupLogin() {
  const form = $('startupLoginForm');
  const screen = $('startupLoginScreen');
  const input = $('startupPinInput');
  const button = $('startupLoginButton');
  const error = $('startupLoginError');
  if (!form || !screen || !input || !button || !error) return;

  let submitting = false;
  const submitPin = async event => {
    event.preventDefault();
    if (submitting) return;
    submitting = true;
    button.disabled = true;
    error.hidden = true;
    try {
      const accepted = await window.posAPI.verifyStartupPin(input.value);
      if (!accepted) {
        error.hidden = false;
        input.value = '';
        input.focus();
        return;
      }
      screen.hidden = true;
      form.reset();
      await init();
    } catch (loginError) {
      error.textContent = 'تعذر فتح النظام. أعد المحاولة أو تواصل مع المسؤول.';
      error.hidden = false;
      input.focus();
    } finally {
      submitting = false;
      button.disabled = false;
    }
  };

  form.addEventListener('submit', submitPin);
  input.addEventListener('input', () => { error.hidden = true; });
  requestAnimationFrame(() => input.focus());
}

bindStartupLogin();
