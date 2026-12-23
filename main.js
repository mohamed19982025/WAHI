const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { MENU_VERSION, applyMenuCatalog, migrateRetiredCategories } = require('./menu-catalog');
const {
  DEFAULT_SECURITY_SETTINGS,
  normalizePassword,
  isValidPasswordValue,
  sanitizeSecuritySettings
} = require('./security-settings');

let mainWindow;
let appDataCache = null;
let dataWriteQueue = Promise.resolve();
let shiftsWriteQueue = Promise.resolve();
let startupAuthenticated = false;
let recoveryNotice = null;
let cachedLogoBase64 = null;
const STARTUP_PIN = '3';

const dataFile = () => path.join(app.getPath('userData'), 'alwahi-pos-data.json');
const dataBackupFile = () => path.join(app.getPath('userData'), 'alwahi-pos-data-backup.json');
const dataLastGoodFile = () => path.join(app.getPath('userData'), 'alwahi-pos-data.last-good.json');
const shiftJournalFile = () => path.join(app.getPath('userData'), 'shift-journal.jsonl');
const shiftsArchiveFile = () => path.join(app.getPath('userData'), 'shifts-archive.json');
const pendingBackupImportFile = () => path.join(app.getPath('userData'), 'pending-backup-import.json');
const securitySettingsFile = () => path.join(app.getPath('userData'), 'alwahi-pos-security.json');
const legacyShiftsArchiveFile = () => path.join(__dirname, 'shifts-archive.json');

let securitySettings = {...DEFAULT_SECURITY_SETTINGS, startupPin: STARTUP_PIN};

function loadSecuritySettings() {
  const file = securitySettingsFile();
  if (!fs.existsSync(file)) {
    securitySettings = {...DEFAULT_SECURITY_SETTINGS, startupPin: STARTUP_PIN};
    return securitySettings;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    securitySettings = sanitizeSecuritySettings(parsed);
  } catch (error) {
    securitySettings = {...DEFAULT_SECURITY_SETTINGS, startupPin: STARTUP_PIN};
    try {
      fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
    } catch (_) {}
  }
  return securitySettings;
}

function saveSecuritySettings(nextSettings) {
  const sanitized = sanitizeSecuritySettings(nextSettings);
  writeAtomicFileSync(securitySettingsFile(), JSON.stringify(sanitized, null, 2), 'security');
  securitySettings = sanitized;
  return securitySettings;
}

function getLogoBase64() {
  if (cachedLogoBase64 === null) {
    try {
      cachedLogoBase64 = fs.readFileSync(path.join(__dirname, 'logo.jpg')).toString('base64');
    } catch (_) {
      cachedLogoBase64 = '';
    }
  }
  return cachedLogoBase64;
}

function createPreUpdateBackups() {
  const userDataDirectory = app.getPath('userData');
  const version = String(app.getVersion()).replace(/[^a-z0-9.-]/gi, '_');
  fs.mkdirSync(userDataDirectory, {recursive: true});
  const files = [
    [dataFile(), path.join(userDataDirectory, `alwahi-pos-data.pre-update-${version}.json`)],
    [shiftsArchiveFile(), path.join(userDataDirectory, `shifts-archive.pre-update-${version}.json`)]
  ];
  for (const [source, backup] of files) {
    if (fs.existsSync(source) && !fs.existsSync(backup)) fs.copyFileSync(source, backup);
  }
}

function normalizeCatalogLabels(catalog) {
  let changed = false;
  if (migrateRetiredCategories(catalog)) changed = true;
  const categoryAliases = new Map([
    ['كبدة وسجق وحواوشي', 'كبدة وسجق'],
    ['الشرقي', 'سندوتشات الجبن'],
    ['ساندوتشات البطاطس', 'سندوتشات البطاطس'],
    ['سندويتشات البطاطس', 'سندوتشات البطاطس'],
    ['سندويشات البطاطس', 'سندوتشات البطاطس']
  ]);

  if (Array.isArray(catalog.categories)) {
    const seen = new Set();
    const categories = [];
    for (const category of catalog.categories) {
      const normalized = categoryAliases.get(category) || category;
      if (normalized !== category) changed = true;
      if (seen.has(normalized)) {
        changed = true;
        continue;
      }
      seen.add(normalized);
      categories.push(normalized);
    }
    if (changed) catalog.categories = categories;
  }

  for (const product of catalog.products || []) {
    const normalizedCategory = categoryAliases.get(product.category);
    if (normalizedCategory) {
      product.category = normalizedCategory;
      changed = true;
    }
    const normalizedName = formatCatalogProductName(product.name, product.category);
    if (normalizedName && normalizedName !== product.name) {
      product.name = normalizedName;
      changed = true;
    }
  }
  return changed;
}

function isCatalogSandwichCategory(category) {
  const key = String(category || '').trim().toLowerCase()
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ');
  if (!key) return false;
  if (key.includes('سندوتش') || key.includes('ساندوتش')) return true;
  return key === 'الشرقي' ||
    key === 'القسم السوري' ||
    key === 'كبده وسجق' ||
    key === 'كبده وسجق وحواوشي' ||
    key === 'قسم الاومليت والبيض';
}

function isCatalogBoxCategory(category) {
  const key = String(category || '').trim().toLowerCase()
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ');
  if (!key) return false;
  return key === 'العلب' || key.startsWith('العلب ');
}

function formatCatalogProductName(name, category) {
  const text = String(name || '').trim();
  if (!text) return text;
  if (isCatalogSandwichCategory(category)) {
    const label = text.replace(/^(?:س\s*\/\s*)+/, '').trim();
    return label ? `س/${label}` : text;
  }
  if (isCatalogBoxCategory(category)) {
    let label = text;
    for (let pass = 0; pass < 4; pass++) {
      const next = label.replace(/^(?:طبق|علب[ةه])(?:\s+|$)/, '').trim();
      if (next === label) break;
      label = next;
    }
    return label ? `علبة ${label}` : text;
  }
  return text;
}

function normalizeCatalogProductNames(catalog) {
  let changed = false;
  for (const product of (catalog && catalog.products) || []) {
    const normalizedName = formatCatalogProductName(product.name, product.category);
    if (normalizedName && normalizedName !== product.name) {
      product.name = normalizedName;
      changed = true;
    }
  }
  return changed;
}

const LOOSE_BREAD_NAMES = ['عيش شامي', 'عيش بلدي صغير', 'عيش بلدي كبير'];
const LOOSE_BREAD_IDS = new Map([
  ['عيش شامي', 'sy015'],
  ['عيش بلدي صغير', 'sy027'],
  ['عيش بلدي كبير', 'sy003']
]);

function ensureLooseBreadAvailability(catalog, freshProducts) {
  if (!catalog || !Array.isArray(catalog.products)) return false;
  let changed = false;
  const looseKey = 'سايب';
  const freshById = new Map((freshProducts || []).map(product => [String(product.id), product]));
  const normalizeName = value => String(value || '').trim().replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه').replace(/\s+/g, ' ');
  for (const breadName of LOOSE_BREAD_NAMES) {
    const preferredId = LOOSE_BREAD_IDS.get(breadName);
    const targetKey = normalizeName(breadName);
    let product = catalog.products.find(item => String(item.id) === preferredId);
    if (!product) {
      product = catalog.products.find(item =>
        normalizeName(item.category) === looseKey && normalizeName(item.name) === targetKey
      );
    }
    if (product) {
      if (String(product.category || '').trim() !== looseKey) {
        product.category = looseKey;
        changed = true;
      }
      if (product.active === false) {
        product.active = true;
        changed = true;
      }
      if (normalizeName(product.name) !== targetKey) {
        product.name = breadName;
        changed = true;
      }
      continue;
    }
    const fresh = freshById.get(preferredId) || {
      id: preferredId,
      name: breadName,
      category: looseKey,
      price: breadName === 'عيش بلدي كبير' ? 3.5 : breadName === 'عيش بلدي صغير' ? 1.5 : 1.25,
      active: true
    };
    catalog.products.push({
      ...fresh,
      name: breadName,
      category: looseKey,
      active: true
    });
    changed = true;
  }
  if (Array.isArray(catalog.categories) && !catalog.categories.includes(looseKey)) {
    catalog.categories.push(looseKey);
    changed = true;
  }
  return changed;
}

function uniqueTempPath(file, tag = 'write') {
  return `${file}.${Date.now()}.${Math.random().toString(36).slice(2)}.${tag}.tmp`;
}

function isRetryableRenameError(error) {
  const code = error && error.code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

function sleepSync(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* bounded spin for Windows AV lock */ }
}

function fsyncDirectoryBestEffort(dirPath) {
  let dirFd;
  try {
    dirFd = fs.openSync(dirPath, 'r');
    fs.fsyncSync(dirFd);
  } catch (_) {
    // Windows NTFS directories often reject fsync; safe to ignore.
  } finally {
    if (dirFd !== undefined) {
      try { fs.closeSync(dirFd); } catch (_) {}
    }
  }
}

function writeAtomicFileSync(file, contents, tag = 'write') {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, {recursive: true});
  const tempFile = uniqueTempPath(file, tag);
  const buffer = Buffer.from(contents, 'utf8');
  let descriptor;
  try {
    descriptor = fs.openSync(tempFile, 'wx');
    fs.writeFileSync(descriptor, buffer);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    const writtenSize = fs.statSync(tempFile).size;
    if (writtenSize !== buffer.length) {
      throw new Error(`Incomplete write to ${path.basename(tempFile)} (${writtenSize}/${buffer.length} bytes)`);
    }
    let lastError;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.renameSync(tempFile, file);
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        if (!isRetryableRenameError(error) || attempt === 5) throw error;
        sleepSync(30 * (attempt + 1));
      }
    }
    if (lastError) throw lastError;
    fsyncDirectoryBestEffort(dir);
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch (_) {}
    }
    try { if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile); } catch (_) {}
    throw error;
  }
}

async function writeAtomicFile(file, contents, tag = 'write') {
  const dir = path.dirname(file);
  await fs.promises.mkdir(dir, {recursive: true});
  const tempFile = uniqueTempPath(file, tag);
  const buffer = Buffer.from(contents, 'utf8');
  let handle;
  try {
    handle = await fs.promises.open(tempFile, 'wx');
    await handle.writeFile(buffer);
    await handle.sync();
    await handle.close();
    handle = null;
    const writtenStat = await fs.promises.stat(tempFile);
    if (writtenStat.size !== buffer.length) {
      throw new Error(`Incomplete write to ${path.basename(tempFile)} (${writtenStat.size}/${buffer.length} bytes)`);
    }
    let lastError;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        await fs.promises.rename(tempFile, file);
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        if (!isRetryableRenameError(error) || attempt === 5) throw error;
        await new Promise(resolve => setTimeout(resolve, 35 * (attempt + 1)));
      }
    }
    if (lastError) throw lastError;
    fsyncDirectoryBestEffort(dir);
  } catch (error) {
    if (handle) {
      try { await handle.close(); } catch (_) {}
    }
    try { await fs.promises.rm(tempFile, {force: true}); } catch (_) {}
    throw error;
  }
}

function isDataSnapshot(value) {
  const isRecord = item => Boolean(item && typeof item === 'object' && !Array.isArray(item));
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    Array.isArray(value.categories) && value.categories.every(category => typeof category === 'string') &&
    Array.isArray(value.products) && value.products.every(isRecord) &&
    (value.orders === undefined || (Array.isArray(value.orders) && value.orders.every(isRecord))) &&
    (value.customers === undefined || (Array.isArray(value.customers) && value.customers.every(isRecord))));
}

function isShiftsArchiveSnapshot(value) {
  const isRecord = item => Boolean(item && typeof item === 'object' && !Array.isArray(item));
  return Array.isArray(value) && value.every(shift => isRecord(shift) &&
    (shift.orders === undefined || (Array.isArray(shift.orders) && shift.orders.every(isRecord))));
}

function readValidSnapshot(file, isValid) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (!text || !text.trim()) return null;
    const value = JSON.parse(text);
    if (!isValid(value)) return null;
    const revision = Number.isFinite(Number(value._saveRevision)) ? Number(value._saveRevision) : 0;
    return {file, text, value, revision, modifiedAt: fs.statSync(file).mtimeMs};
  } catch (_) {
    return null;
  }
}

function compareSnapshotsNewestFirst(a, b) {
  if (a.revision > 0 && b.revision > 0 && a.revision !== b.revision) {
    return b.revision - a.revision;
  }
  return b.modifiedAt - a.modifiedAt;
}

function newestValidSnapshot(file, isValid, extraFiles = []) {
  const baseName = path.basename(file);
  const dir = path.dirname(file);
  let relatedFiles = [];
  try {
    relatedFiles = fs.readdirSync(dir)
      .filter(name => name.startsWith(`${baseName}.`) &&
        (name.endsWith('.tmp') || name.includes('.pre-update-') || name.includes('.corrupt-') || name.includes('.superseded-') || name.includes('.last-good')))
      .map(name => path.join(dir, name));
  } catch (_) {}

  const current = readValidSnapshot(file, isValid);
  const tempCandidates = relatedFiles
    .filter(candidate => candidate.endsWith('.tmp'))
    .map(candidate => readValidSnapshot(candidate, isValid))
    .filter(Boolean)
    .sort(compareSnapshotsNewestFirst);
  const mirrorCandidates = [...new Set(extraFiles)]
    .map(candidate => readValidSnapshot(candidate, isValid))
    .filter(Boolean)
    .sort(compareSnapshotsNewestFirst);

  // A complete staged write or higher-revision mirror backup newer than the active file
  // is the best evidence of the last save. A pre-update copy can have a newer timestamp
  // while containing the same older data as the active file.
  if (current) {
    const bestLiveCandidate = [...tempCandidates, ...mirrorCandidates]
      .sort(compareSnapshotsNewestFirst)[0];
    if (bestLiveCandidate) {
      const newerByRevision = bestLiveCandidate.revision > 0 && current.revision > 0 && bestLiveCandidate.revision > current.revision;
      const newerByTempMtime = bestLiveCandidate.file.endsWith('.tmp') && bestLiveCandidate.modifiedAt > current.modifiedAt;
      if (newerByRevision || newerByTempMtime) {
        return bestLiveCandidate;
      }
    }
    return current;
  }

  const backupCandidates = [...new Set([
    ...relatedFiles.filter(candidate => !candidate.endsWith('.tmp')),
    ...extraFiles
  ])]
    .map(candidate => readValidSnapshot(candidate, isValid))
    .filter(Boolean)
    .sort(compareSnapshotsNewestFirst);
  return [...tempCandidates, ...backupCandidates]
    .sort(compareSnapshotsNewestFirst)[0] || null;
}

function recoverSnapshot(file, isValid, extraFiles = []) {
  const snapshot = newestValidSnapshot(file, isValid, extraFiles);
  if (!snapshot) return null;
  if (path.resolve(snapshot.file) !== path.resolve(file)) {
    const hadExisting = fs.existsSync(file);
    if (hadExisting) {
      const suffix = readValidSnapshot(file, isValid) ? 'superseded' : 'corrupt';
      try { fs.copyFileSync(file, `${file}.${suffix}-${Date.now()}`); } catch (_) {}
    }
    writeAtomicFileSync(file, snapshot.text, 'recovery');
    console.warn(`Recovered ${path.basename(file)} from ${path.basename(snapshot.file)}.`);
    if (path.resolve(file) === path.resolve(dataFile())) {
      recoveryNotice = {
        type: 'recovered-from-backup',
        source: path.basename(snapshot.file),
        message: 'تمت استعادة آخر بيانات محفوظة للوردية تلقائيًا بعد إغلاق مفاجئ أو انقطاع الكهرباء.'
      };
    }
  }
  return snapshot.value;
}

function appendShiftJournalSync(entry) {
  const journalPath = path.join(app.getPath('userData'), 'shift-journal.jsonl');
  fs.mkdirSync(path.dirname(journalPath), {recursive: true});
  const line = JSON.stringify({...entry, journaledAt: new Date().toISOString()}) + '\n';
  let fd;
  try {
    fd = fs.openSync(journalPath, 'a');
    fs.writeFileSync(fd, line, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

function readShiftJournalEntries() {
  const journalPath = path.join(app.getPath('userData'), 'shift-journal.jsonl');
  if (!fs.existsSync(journalPath)) return [];
  const entries = [];
  try {
    const raw = fs.readFileSync(journalPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === 'object') entries.push(parsed);
      } catch (_) {
        // Ignore a single torn trailing line from a sudden power cut; keep all valid prior lines.
      }
    }
  } catch (_) {}
  return entries;
}

function rotateShiftJournalIfNeeded(currentShift) {
  const journalPath = path.join(app.getPath('userData'), 'shift-journal.jsonl');
  try {
    if (!fs.existsSync(journalPath)) return;
    const size = fs.statSync(journalPath).size;
    if (size < 5 * 1024 * 1024) return;
    const keepLines = [];
    const shiftId = currentShift && currentShift.id ? String(currentShift.id) : '';
    for (const entry of readShiftJournalEntries()) {
      if (shiftId && entry.shiftId === shiftId) keepLines.push(JSON.stringify(entry));
    }
    writeAtomicFileSync(journalPath, keepLines.length ? keepLines.join('\n') + '\n' : '', 'journal-rotate');
  } catch (_) {}
}

function replayShiftJournalIntoData(data) {
  const entries = readShiftJournalEntries();
  if (!entries.length) return false;
  const activeShiftId = data.currentShift && data.currentShift.id ? String(data.currentShift.id) : '';
  const dataRevision = Number(data._saveRevision) || 0;
  // Replay only journal entries newer than the snapshot revision.
  const newerEntries = entries.filter(entry =>
    Number(entry.revision) > dataRevision && (!activeShiftId || !entry.shiftId || entry.shiftId === activeShiftId)
  );
  if (!newerEntries.length) return false;

  if (!Array.isArray(data.orders)) data.orders = [];
  let recoveredOrders = 0;
  let recoveredShift = false;
  const ordersById = new Map(data.orders.map(order => [String(order.id || ''), order]));

  for (const entry of newerEntries) {
    if (entry.type === 'shift-snapshot' && entry.currentShift && entry.currentShift.id) {
      if (!data.currentShift || !data.currentShift.id || data.currentShift.id === entry.currentShift.id) {
        data.currentShift = JSON.parse(JSON.stringify(entry.currentShift));
        recoveredShift = true;
      }
      if (Number(entry.nextOrderNumber) > Number(data.settings && data.settings.nextOrderNumber || 0)) {
        data.settings = data.settings || {};
        data.settings.nextOrderNumber = Number(entry.nextOrderNumber);
      }
    }
    if (entry.type === 'order-upsert' && entry.order && entry.order.id) {
      const id = String(entry.order.id);
      ordersById.set(id, JSON.parse(JSON.stringify(entry.order)));
      recoveredOrders++;
    }
    if (entry.type === 'order-delete' && entry.orderId) {
      ordersById.delete(String(entry.orderId));
    }
    if (entry.type === 'shift-expenses' && Array.isArray(entry.expenses) && data.currentShift) {
      data.currentShift.expenses = JSON.parse(JSON.stringify(entry.expenses));
      recoveredShift = true;
    }
    if (Number(entry.revision) > Number(data._saveRevision || 0)) {
      data._saveRevision = Number(entry.revision);
    }
  }

  if (!recoveredOrders && !recoveredShift) return false;
  data.orders = [...ordersById.values()].sort((a, b) => {
    const tA = new Date(a.timestamp || 0).getTime() || 0;
    const tB = new Date(b.timestamp || 0).getTime() || 0;
    return tB - tA;
  });
  recoveryNotice = {
    type: 'recovered-from-journal',
    recoveredOrders,
    message: `تمت استعادة ${recoveredOrders ? `${recoveredOrders} طلب` : 'بيانات الوردية'} من سجل الأمان بعد انقطاع الكهرباء.`
  };
  return true;
}

function journalOrderSerializationCache() {
  if (!globalThis.__alwahiJournalOrderCache) globalThis.__alwahiJournalOrderCache = new Map();
  return globalThis.__alwahiJournalOrderCache;
}

function recordJournalDiff(previous, next, revision) {
  try {
    const orderCache = journalOrderSerializationCache();
    const shiftId = next && next.currentShift && next.currentShift.id ? String(next.currentShift.id) : '';
    const prevOrdersMap = new Map();
    for (const order of (previous && Array.isArray(previous.orders) ? previous.orders : [])) {
      if (!order || !order.id) continue;
      const id = String(order.id);
      let serialized = orderCache.get(id);
      if (serialized === undefined) {
        serialized = JSON.stringify(order);
        orderCache.set(id, serialized);
      }
      prevOrdersMap.set(id, serialized);
    }
    const nextOrders = next && Array.isArray(next.orders) ? next.orders : [];
    const nextOrdersIds = new Set();
    let wroteOrderEvent = false;
    for (const order of nextOrders) {
      if (!order || !order.id) continue;
      const id = String(order.id);
      nextOrdersIds.add(id);
      const serialized = JSON.stringify(order);
      if (prevOrdersMap.get(id) !== serialized) {
        orderCache.set(id, serialized);
        appendShiftJournalSync({
          type: 'order-upsert',
          revision,
          shiftId: String(order.shiftId || shiftId),
          order
        });
        wroteOrderEvent = true;
      }
    }
    for (const prevId of prevOrdersMap.keys()) {
      if (!nextOrdersIds.has(prevId)) {
        orderCache.delete(prevId);
        appendShiftJournalSync({
          type: 'order-delete',
          revision,
          shiftId,
          orderId: prevId
        });
        wroteOrderEvent = true;
      }
    }
    const prevShiftJson = JSON.stringify(previous && previous.currentShift || null);
    const nextShiftJson = JSON.stringify(next && next.currentShift || null);
    if (wroteOrderEvent || prevShiftJson !== nextShiftJson) {
      appendShiftJournalSync({
        type: 'shift-snapshot',
        revision,
        shiftId,
        currentShift: next && next.currentShift ? next.currentShift : null,
        nextOrderNumber: next && next.settings ? Number(next.settings.nextOrderNumber || 1) : 1
      });
    }
    rotateShiftJournalIfNeeded(next && next.currentShift);
  } catch (error) {
    console.warn('Could not append to shift recovery journal:', error && error.message ? error.message : error);
  }
}

function recoverPendingBackupImport() {
  const journalFile = pendingBackupImportFile();
  if (!fs.existsSync(journalFile)) return false;

  let journal;
  try {
    journal = JSON.parse(fs.readFileSync(journalFile, 'utf8'));
  } catch (error) {
    const preservedFile = `${journalFile}.corrupt-${Date.now()}`;
    try { fs.copyFileSync(journalFile, preservedFile); } catch (_) {}
    throw new Error(`تعذر استكمال استيراد نسخة احتياطية بدأ سابقًا. احتفظنا بسجل الاستيراد في: ${preservedFile}`);
  }

  if (!journal || journal.format !== 1 || !isDataSnapshot(journal.data) || !isShiftsArchiveSnapshot(journal.shiftsArchive)) {
    throw new Error('سجل استيراد النسخة الاحتياطية غير مكتمل. لم يتم تجاهله حتى لا تختلط ملفات البيانات.');
  }

  writeAtomicFileSync(dataFile(), JSON.stringify(journal.data, null, 2), 'import-recovery-data');
  const archiveText = JSON.stringify(journal.shiftsArchive, null, 2);
  writeAtomicFileSync(shiftsArchiveFile(), archiveText, 'import-recovery-archive');
  try {
    writeAtomicFileSync(path.join(app.getPath('userData'), 'shifts-archive-backup.json'), archiveText, 'import-recovery-backup');
  } catch (error) {
    console.warn('Recovered the imported shift archive, but could not refresh its secondary backup.', error);
  }
  appDataCache = journal.data;
  journalOrderSerializationCache().clear();
  fs.rmSync(journalFile, {force: true});
  console.warn('Completed a backup import that was interrupted by a previous shutdown.');
  return true;
}

function initialData(includeMenu = true) {
  const catalog = {
    settings: {
      restaurantName: 'مطاعم الواحي',
      cashierPrinter: 'XP-80C',
      kitchenPrinter: 'XP-80(copy3)',
      printerRoutingVersion: 3,
      printerRoutingMode: 'separate',
      allReceiptsPrinter: 'XP-80C',
      currency: 'ج.م',
      deliveryFee: 10,
      receiptFooter: 'شكرًا لزيارتكم — مطاعم الواحي',
      nextOrderNumber: 1
    },
    categories: [
      'سندوتشات الفول',
      'سندوتشات الطعمية',
      'سندوتشات الأومليت',
      'سندوتشات البطاطس',
      'سندوتشات الجبن',
      'سندوتشات شرقي',
      'الشرقي',
      'العلب',
      'سايب',
      'القسم السوري',
      'كبدة وسجق وحواوشي',
      'سندوتشات الحلو',
      'الإضافات',
      'عروض'
    ],
    products: [
      // ─── سندوتشات الفول ───
      {id:'f001',name:'فول شامي',category:'سندوتشات الفول',price:10,active:true},
      {id:'f002',name:'فول بلدي',category:'سندوتشات الفول',price:11,active:true},
      {id:'f003',name:'فول الواحي شامي',category:'سندوتشات الفول',price:10,active:true},
      {id:'f004',name:'فول الواحي بلدي',category:'سندوتشات الفول',price:11,active:true},
      {id:'f005',name:'فول مخصوص شامي',category:'سندوتشات الفول',price:11,active:true},
      {id:'f006',name:'فول مخصوص بلدي',category:'سندوتشات الفول',price:12,active:true},
      {id:'f007',name:'فول اسكندراني شامي',category:'سندوتشات الفول',price:11,active:true},
      {id:'f008',name:'فول اسكندراني بلدي',category:'سندوتشات الفول',price:12,active:true},
      {id:'f009',name:'فول صاصه شامي',category:'سندوتشات الفول',price:11,active:true},
      {id:'f010',name:'فول صاصه بلدي',category:'سندوتشات الفول',price:12,active:true},
      {id:'f011',name:'فول زبدة شامي',category:'سندوتشات الفول',price:12,active:true},
      {id:'f012',name:'فول زبدة بلدي',category:'سندوتشات الفول',price:13,active:true},
      {id:'f013',name:'فول أومليت شامي',category:'سندوتشات الفول',price:20,active:true},
      {id:'f014',name:'فول أومليت بلدي',category:'سندوتشات الفول',price:22,active:true},
      {id:'f015',name:'فول على بيض شامي',category:'سندوتشات الفول',price:18,active:true},
      {id:'f016',name:'فول على بيض بلدي',category:'سندوتشات الفول',price:20,active:true},
      {id:'f017',name:'فول على باذنجان شامي',category:'سندوتشات الفول',price:12,active:true},
      {id:'f018',name:'فول على باذنجان بلدي',category:'سندوتشات الفول',price:13,active:true},
      {id:'f019',name:'فول على بابا غنوج شامي',category:'سندوتشات الفول',price:12,active:true},
      {id:'f020',name:'فول على بابا غنوج بلدي',category:'سندوتشات الفول',price:13,active:true},
      {id:'f021',name:'فول سوسيس شامي',category:'سندوتشات الفول',price:20,active:true},
      {id:'f022',name:'فول سوسيس بلدي',category:'سندوتشات الفول',price:21,active:true},
      {id:'f023',name:'فول سجق شامي',category:'سندوتشات الفول',price:25,active:true},
      {id:'f024',name:'فول سجق بلدي',category:'سندوتشات الفول',price:26,active:true},
      {id:'f025',name:'فول بسطرمة شامي',category:'سندوتشات الفول',price:25,active:true},
      {id:'f026',name:'فول بسطرمة بلدي',category:'سندوتشات الفول',price:26,active:true},
      {id:'f027',name:'فول بالفلفل شامي',category:'سندوتشات الفول',price:11,active:true},
      {id:'f028',name:'فول بالفلفل بلدي',category:'سندوتشات الفول',price:12,active:true},
      {id:'f029',name:'فول حار شامي',category:'سندوتشات الفول',price:11,active:true},
      {id:'f030',name:'فول حار بلدي',category:'سندوتشات الفول',price:12,active:true},
      {id:'f031',name:'فول على بطاطس شامي',category:'سندوتشات الفول',price:15,active:true},
      {id:'f032',name:'فول على بطاطس بلدي',category:'سندوتشات الفول',price:16,active:true},
      {id:'f033',name:'فول زيت زيتون شامي',category:'سندوتشات الفول',price:11,active:true},
      {id:'f034',name:'فول زيت زيتون بلدي',category:'سندوتشات الفول',price:12,active:true},

      // ─── سندوتشات الطعمية ───
      {id:'t001',name:'طعمية شامي',category:'سندوتشات الطعمية',price:10,active:true},
      {id:'t002',name:'طعمية بلدي',category:'سندوتشات الطعمية',price:11,active:true},
      {id:'t003',name:'طعمية مخصوص شامي',category:'سندوتشات الطعمية',price:11,active:true},
      {id:'t004',name:'طعمية مخصوص بلدي',category:'سندوتشات الطعمية',price:12,active:true},
      {id:'t005',name:'طعمية ميكس شامي',category:'سندوتشات الطعمية',price:13,active:true},
      {id:'t006',name:'طعمية ميكس بلدي',category:'سندوتشات الطعمية',price:14,active:true},
      {id:'t007',name:'طعمية محشية شامي',category:'سندوتشات الطعمية',price:11,active:true},
      {id:'t008',name:'طعمية محشية بلدي',category:'سندوتشات الطعمية',price:12,active:true},
      {id:'t009',name:'طعمية عين كتكوت شامي',category:'سندوتشات الطعمية',price:20,active:true},
      {id:'t010',name:'طعمية عين كتكوت بلدي',category:'سندوتشات الطعمية',price:22,active:true},
      {id:'t011',name:'طعمية على بيض شامي',category:'سندوتشات الطعمية',price:18,active:true},
      {id:'t012',name:'طعمية على بيض بلدي',category:'سندوتشات الطعمية',price:20,active:true},
      {id:'t013',name:'طعمية على جبنه قديمة شامي',category:'سندوتشات الطعمية',price:12,active:true},
      {id:'t014',name:'طعمية على جبنه قديمة بلدي',category:'سندوتشات الطعمية',price:13,active:true},
      {id:'t015',name:'طعمية على جبنه قريش شامي',category:'سندوتشات الطعمية',price:12,active:true},
      {id:'t016',name:'طعمية على جبنه قريش بلدي',category:'سندوتشات الطعمية',price:13,active:true},
      {id:'t017',name:'طعمية على بسطرمة شامي',category:'سندوتشات الطعمية',price:20,active:true},
      {id:'t018',name:'طعمية على بسطرمة بلدي',category:'سندوتشات الطعمية',price:22,active:true},
      {id:'t019',name:'طعمية على سوسيس شامي',category:'سندوتشات الطعمية',price:20,active:true},
      {id:'t020',name:'طعمية على سوسيس بلدي',category:'سندوتشات الطعمية',price:22,active:true},
      {id:'t021',name:'طعمية على بابا غنوج شامي',category:'سندوتشات الطعمية',price:12,active:true},
      {id:'t022',name:'طعمية على بابا غنوج بلدي',category:'سندوتشات الطعمية',price:13,active:true},
      {id:'t023',name:'طعمية على مسقعه شامي',category:'سندوتشات الطعمية',price:12,active:true},
      {id:'t024',name:'طعمية على مسقعه بلدي',category:'سندوتشات الطعمية',price:13,active:true},
      {id:'t025',name:'طعمية على باذنجان شامي',category:'سندوتشات الطعمية',price:12,active:true},
      {id:'t026',name:'طعمية على باذنجان بلدي',category:'سندوتشات الطعمية',price:13,active:true},
      {id:'t027',name:'طعمية على بطاطس شامي',category:'سندوتشات الطعمية',price:15,active:true},
      {id:'t028',name:'طعمية على بطاطس بلدي',category:'سندوتشات الطعمية',price:16,active:true},
      {id:'t029',name:'طعمية على أومليت شامي',category:'سندوتشات الطعمية',price:20,active:true},
      {id:'t030',name:'طعمية على أومليت بلدي',category:'سندوتشات الطعمية',price:21,active:true},
      {id:'t031',name:'طعمية كيري شامي',category:'سندوتشات الطعمية',price:15,active:true},
      {id:'t032',name:'طعمية كيري بلدي',category:'سندوتشات الطعمية',price:17,active:true},
      {id:'t033',name:'طعمية شيدر شامي',category:'سندوتشات الطعمية',price:15,active:true},
      {id:'t034',name:'طعمية شيدر بلدي',category:'سندوتشات الطعمية',price:17,active:true},
      {id:'t035',name:'طعمية رومي شامي',category:'سندوتشات الطعمية',price:15,active:true},
      {id:'t036',name:'طعمية رومي بلدي',category:'سندوتشات الطعمية',price:17,active:true},
      {id:'t037',name:'طعمية موتزاريلا شامي',category:'سندوتشات الطعمية',price:15,active:true},
      {id:'t038',name:'طعمية موتزاريلا بلدي',category:'سندوتشات الطعمية',price:17,active:true},

      // ─── سندوتشات الأومليت ───
      {id:'o001',name:'أومليت سادة شامي',category:'سندوتشات الأومليت',price:16,active:true},
      {id:'o002',name:'أومليت سادة بلدي',category:'سندوتشات الأومليت',price:18,active:true},
      {id:'o003',name:'أومليت رومي شامي',category:'سندوتشات الأومليت',price:20,active:true},
      {id:'o004',name:'أومليت رومي بلدي',category:'سندوتشات الأومليت',price:21,active:true},
      {id:'o005',name:'أومليت سجق شامي',category:'سندوتشات الأومليت',price:25,active:true},
      {id:'o006',name:'أومليت سجق بلدي',category:'سندوتشات الأومليت',price:26,active:true},
      {id:'o007',name:'أومليت بسطرمه شامي',category:'سندوتشات الأومليت',price:25,active:true},
      {id:'o008',name:'أومليت بسطرمه بلدي',category:'سندوتشات الأومليت',price:26,active:true},
      {id:'o009',name:'أومليت سوسيس شامي',category:'سندوتشات الأومليت',price:25,active:true},
      {id:'o010',name:'أومليت سوسيس بلدي',category:'سندوتشات الأومليت',price:26,active:true},
      {id:'o011',name:'أومليت موتزاريلا شامي',category:'سندوتشات الأومليت',price:20,active:true},
      {id:'o012',name:'أومليت موتزاريلا بلدي',category:'سندوتشات الأومليت',price:21,active:true},
      {id:'o013',name:'بيض أومليت خلطة شامي',category:'سندوتشات الأومليت',price:18,active:true},
      {id:'o014',name:'بيض أومليت خلطة بلدي',category:'سندوتشات الأومليت',price:20,active:true},
      {id:'o015',name:'بيض أومليت بيتزا شامي',category:'سندوتشات الأومليت',price:25,active:true},
      {id:'o016',name:'بيض أومليت بيتزا بلدي',category:'سندوتشات الأومليت',price:26,active:true},
      {id:'o017',name:'أومليت اباتشي شامي',category:'سندوتشات الأومليت',price:27,active:true},
      {id:'o018',name:'أومليت اباتشي بلدي',category:'سندوتشات الأومليت',price:30,active:true},
      {id:'o019',name:'أومليت مكس جبن شامي',category:'سندوتشات الأومليت',price:25,active:true},
      {id:'o020',name:'أومليت مكس جبن بلدي',category:'سندوتشات الأومليت',price:26,active:true},
      {id:'o021',name:'أومليت زبدة شامي',category:'سندوتشات الأومليت',price:17,active:true},
      {id:'o022',name:'أومليت زبدة بلدي',category:'سندوتشات الأومليت',price:18,active:true},
      {id:'o023',name:'بيض مسلوق مدحرج شامي',category:'سندوتشات الأومليت',price:14,active:true},
      {id:'o024',name:'بيض مسلوق مدحرج بلدي',category:'سندوتشات الأومليت',price:15,active:true},
      {id:'o025',name:'بيض مسلوق زبدة شامي',category:'سندوتشات الأومليت',price:14,active:true},
      {id:'o026',name:'بيض مسلوق زبدة بلدي',category:'سندوتشات الأومليت',price:15,active:true},
      {id:'o027',name:'بيض مسلوق شامي',category:'سندوتشات الأومليت',price:15,active:true},
      {id:'o028',name:'بيض مسلوق بلدي',category:'سندوتشات الأومليت',price:16,active:true},
      {id:'o029',name:'أومليت بسطرمة دبل شامي',category:'سندوتشات الأومليت',price:30,active:true},
      {id:'o030',name:'أومليت بسطرمة دبل بلدي',category:'سندوتشات الأومليت',price:31,active:true},
      {id:'o031',name:'أومليت فلفل شامي',category:'سندوتشات الأومليت',price:17,active:true},
      {id:'o032',name:'أومليت فلفل بلدي',category:'سندوتشات الأومليت',price:18,active:true},
      {id:'o033',name:'أومليت كيرى شامي',category:'سندوتشات الأومليت',price:20,active:true},
      {id:'o034',name:'أومليت كيرى بلدي',category:'سندوتشات الأومليت',price:21,active:true},
             {id:'j006',name:'جبنه فيتا بلدي',category:'سندوتشات الجبن',price:17,active:true},
      {id:'j007',name:'جبنه مقلية شامي',category:'سندوتشات الجبن',price:25,active:true},
      {id:'j008',name:'جبنه مقلية بلدي',category:'سندوتشات الجبن',price:27,active:true},
      {id:'j009',name:'جبنه مقلية على بطاطس شامي',category:'سندوتشات الجبن',price:30,active:true},
      {id:'j010',name:'جبنه مقلية على بطاطس بلدي',category:'سندوتشات الجبن',price:32,active:true},
      {id:'j011',name:'جبنه جامبو شامي',category:'سندوتشات الجبن',price:35,active:true},
      {id:'j012',name:'جبنه جامبو بلدي',category:'سندوتشات الجبن',price:38,active:true},

      // ─── سندوتشات شرقي ───
      {id:'sh001',name:'شكشوكة شامي',category:'سندوتشات شرقي',price:13,active:true},
      {id:'sh002',name:'شكشوكة بلدي',category:'سندوتشات شرقي',price:14,active:true},
      {id:'sh003',name:'مسقعه شامي',category:'سندوتشات شرقي',price:12,active:true},
      {id:'sh004',name:'مسقعه بلدي',category:'سندوتشات شرقي',price:13,active:true},
      {id:'sh005',name:'بابا غنوج شامي',category:'سندوتشات شرقي',price:12,active:true},
      {id:'sh006',name:'بابا غنوج بلدي',category:'سندوتشات شرقي',price:13,active:true},
      {id:'sh007',name:'مسقعه سجق شامي',category:'سندوتشات شرقي',price:17,active:true},
      {id:'sh008',name:'مسقعه سجق بلدي',category:'سندوتشات شرقي',price:20,active:true},
      {id:'sh009',name:'ديناميت شامي',category:'سندوتشات شرقي',price:25,active:true},
      {id:'sh010',name:'ديناميت بلدي',category:'سندوتشات شرقي',price:30,active:true},
      {id:'sh011',name:'عجة بلدي شامي',category:'سندوتشات شرقي',price:20,active:true},
      {id:'sh012',name:'عجة بلدي بلدي',category:'سندوتشات شرقي',price:22,active:true},
      {id:'sh013',name:'عجة فرنساوي شامي',category:'سندوتشات شرقي',price:15,active:true},
      {id:'sh014',name:'عجة فرنساوي بلدي',category:'سندوتشات شرقي',price:17,active:true},

      // ─── الشرقي ───
      {id:'sr001',name:'جبنه قريش بيض شامي',category:'الشرقي',price:17,active:true},
      {id:'sr002',name:'جبنه قريش بيض بلدي',category:'الشرقي',price:20,active:true},
      {id:'sr003',name:'جبنه قديمة بيض شامي',category:'الشرقي',price:17,active:true},
      {id:'sr004',name:'جبنه قديمة بيض بلدي',category:'الشرقي',price:20,active:true},
      {id:'sr005',name:'جبنه قريش رومي شامي',category:'الشرقي',price:17,active:true},
      {id:'sr006',name:'جبنه قريش رومي بلدي',category:'الشرقي',price:20,active:true},
      {id:'sr007',name:'جبنه قريش شيدر شامي',category:'الشرقي',price:17,active:true},
      {id:'sr008',name:'جبنه قريش شيدر بلدي',category:'الشرقي',price:20,active:true},
      {id:'sr009',name:'جبنه قريش موتزاريلا شامي',category:'الشرقي',price:17,active:true},
      {id:'sr010',name:'جبنه قريش موتزاريلا بلدي',category:'الشرقي',price:20,active:true},
      {id:'sr011',name:'جبنه قديمة اوي شامي',category:'الشرقي',price:17,active:true},
      {id:'sr012',name:'جبنه قديمة اوي بلدي',category:'الشرقي',price:20,active:true},
      {id:'sr013',name:'جبنه قديمة شيدر شامي',category:'الشرقي',price:17,active:true},
      {id:'sr014',name:'جبنه قديمة شيدر بلدي',category:'الشرقي',price:20,active:true},
      {id:'sr015',name:'جبنه قديمة موتزاريلا شامي',category:'الشرقي',price:17,active:true},
      {id:'sr016',name:'جبنه قديمة موتزاريلا بلدي',category:'الشرقي',price:20,active:true},

      // ─── العلب (صغير / وسط / كبير) ───
      {id:'e001',name:'فول سادة صغير',category:'العلب',price:10,active:true},
      {id:'e002',name:'فول سادة وسط',category:'العلب',price:15,active:true},
      {id:'e003',name:'فول سادة كبير',category:'العلب',price:20,active:true},
      {id:'e004',name:'فول محوج صغير',category:'العلب',price:10,active:true},
      {id:'e005',name:'فول محوج وسط',category:'العلب',price:15,active:true},
      {id:'e006',name:'فول محوج كبير',category:'العلب',price:22,active:true},
      {id:'e007',name:'فول زبدة صغير',category:'العلب',price:12,active:true},
      {id:'e008',name:'فول زبدة وسط',category:'العلب',price:17,active:true},
      {id:'e009',name:'فول زبدة كبير',category:'العلب',price:22,active:true},
      {id:'e010',name:'فول حار صغير',category:'العلب',price:12,active:true},
      {id:'e011',name:'فول حار وسط',category:'العلب',price:17,active:true},
      {id:'e012',name:'فول حار كبير',category:'العلب',price:22,active:true},
      {id:'e013',name:'فول صاصه صغير',category:'العلب',price:12,active:true},
      {id:'e014',name:'فول صاصه وسط',category:'العلب',price:17,active:true},
      {id:'e015',name:'فول صاصه كبير',category:'العلب',price:22,active:true},
      {id:'e016',name:'فول اسكندراني صغير',category:'العلب',price:12,active:true},
      {id:'e017',name:'فول اسكندراني وسط',category:'العلب',price:17,active:true},
      {id:'e018',name:'فول اسكندراني كبير',category:'العلب',price:22,active:true},
      {id:'e019',name:'فول سجق صغير',category:'العلب',price:15,active:true},
      {id:'e020',name:'فول سجق وسط',category:'العلب',price:20,active:true},
      {id:'e021',name:'فول سجق كبير',category:'العلب',price:25,active:true},
      {id:'e022',name:'فول سوسيس صغير',category:'العلب',price:15,active:true},
      {id:'e023',name:'فول سوسيس وسط',category:'العلب',price:20,active:true},
      {id:'e024',name:'فول سوسيس كبير',category:'العلب',price:25,active:true},
      {id:'e025',name:'فول بسطرمة صغير',category:'العلب',price:20,active:true},
      {id:'e026',name:'فول بسطرمة وسط',category:'العلب',price:25,active:true},
      {id:'e027',name:'فول بسطرمة كبير',category:'العلب',price:30,active:true},
      {id:'e028',name:'فول بيض مقلي صغير',category:'العلب',price:15,active:true},
      {id:'e029',name:'فول بيض مقلي وسط',category:'العلب',price:25,active:true},
      {id:'e030',name:'فول بيض مقلي كبير',category:'العلب',price:30,active:true},
      {id:'e031',name:'فول بيض مسلوق صغير',category:'العلب',price:15,active:true},
      {id:'e032',name:'فول بيض مسلوق وسط',category:'العلب',price:25,active:true},
      {id:'e033',name:'فول بيض مسلوق كبير',category:'العلب',price:30,active:true},
      {id:'e034',name:'بابا غنوج صغير',category:'العلب',price:12,active:true},
      {id:'e035',name:'بابا غنوج وسط',category:'العلب',price:17,active:true},
      {id:'e036',name:'بابا غنوج كبير',category:'العلب',price:25,active:true},
      {id:'e037',name:'مسقعه صغير',category:'العلب',price:12,active:true},
      {id:'e038',name:'مسقعه وسط',category:'العلب',price:17,active:true},
      {id:'e039',name:'مسقعه كبير',category:'العلب',price:25,active:true},
      {id:'e040',name:'مسقعه سجق صغير',category:'العلب',price:15,active:true},
      {id:'e041',name:'مسقعه سجق وسط',category:'العلب',price:25,active:true},
      {id:'e042',name:'مسقعه سجق كبير',category:'العلب',price:30,active:true},
      {id:'e043',name:'شكشوكه صغير',category:'العلب',price:15,active:true},
      {id:'e044',name:'شكشوكه وسط',category:'العلب',price:20,active:true},
      {id:'e045',name:'شكشوكه كبير',category:'العلب',price:25,active:true},
      {id:'e046',name:'جبنه قديمة صغير',category:'العلب',price:12,active:true},
      {id:'e047',name:'جبنه قديمة وسط',category:'العلب',price:17,active:true},
      {id:'e048',name:'جبنه قديمة كبير',category:'العلب',price:20,active:true},
      {id:'e049',name:'جبنه قريش صغير',category:'العلب',price:12,active:true},
      {id:'e050',name:'جبنه قريش وسط',category:'العلب',price:17,active:true},
      {id:'e051',name:'جبنه قريش كبير',category:'العلب',price:20,active:true},
      {id:'e052',name:'مهروسة صغير',category:'العلب',price:12,active:true},
      {id:'e053',name:'مهروسة وسط',category:'العلب',price:17,active:true},
      {id:'e054',name:'مهروسة كبير',category:'العلب',price:20,active:true},
      {id:'e055',name:'مهروسة زبدة صغير',category:'العلب',price:15,active:true},
      {id:'e056',name:'مهروسة زبدة وسط',category:'العلب',price:20,active:true},
      {id:'e057',name:'مهروسة زبدة كبير',category:'العلب',price:25,active:true},
      {id:'e058',name:'مهروسة بيض مسلوق صغير',category:'العلب',price:20,active:true},
      {id:'e059',name:'مهروسة بيض مسلوق وسط',category:'العلب',price:25,active:true},
      {id:'e060',name:'مهروسة بيض مسلوق كبير',category:'العلب',price:30,active:true},
      {id:'e061',name:'علبة باذنجان',category:'العلب',price:10,active:true},
      {id:'e062',name:'علبة ليمون',category:'العلب',price:10,active:true},
      {id:'e063',name:'علبة مخلل',category:'العلب',price:5,active:true},
      {id:'e064',name:'علبة بطاطس مخللة',category:'العلب',price:10,active:true},
      {id:'e065',name:'طبق طماطم مخللة',category:'العلب',price:10,active:true},
      {id:'e066',name:'طبق طرشي مشكل',category:'العلب',price:10,active:true},
      {id:'e067',name:'طبق علبة طحينة',category:'العلب',price:10,active:true},
      {id:'e068',name:'علبة زيتون',category:'العلب',price:15,active:true},
      {id:'e069',name:'علبة خيار مخلل',category:'العلب',price:10,active:true},
      {id:'e070',name:'جرجير',category:'العلب',price:2,active:true},

      // ─── سايب ───
      {id:'sy000',name:'عنصر فارغ',category:'سايب',price:10,active:true,customItem:true},
      {id:'sy001',name:'عجينة طعمية',category:'سايب',price:10,active:true},
      {id:'sy002',name:'كيس فول',category:'سايب',price:10,active:true},
      {id:'sy003',name:'عيش بلدي كبير',category:'سايب',price:3.5,active:true},
      {id:'sy004',name:'مخلل',category:'سايب',price:10,active:true},
      {id:'sy005',name:'علبة بطاطس مخللة',category:'سايب',price:10,active:true},
      {id:'sy006',name:'طبق طماطم مخللة',category:'سايب',price:10,active:true},
      {id:'sy007',name:'علبة طحينة',category:'سايب',price:10,active:true},
      {id:'sy008',name:'علبة زيتون',category:'سايب',price:10,active:true},
      {id:'sy009',name:'علبة خيار مخلل',category:'سايب',price:10,active:true},
      {id:'sy010',name:'جرجير',category:'سايب',price:10,active:true},
      {id:'sy011',name:'طبق توست',category:'سايب',price:5,active:true},
      {id:'sy012',name:'طبق أومليت رومي',category:'سايب',price:10,active:true},
      {id:'sy013',name:'علبة سلطة',category:'سايب',price:10,active:true},
      {id:'sy014',name:'طبق بتنجان مقلي',category:'سايب',price:10,active:true},
      {id:'sy015',name:'عيش شامي',category:'سايب',price:1.25,active:true},
      {id:'sy016',name:'طبق بانية صغير',category:'سايب',price:10,active:true},
      {id:'sy017',name:'كيس عجينة',category:'سايب',price:10,active:true},
      {id:'sy018',name:'علبة فلفل مقلي',category:'سايب',price:10,active:true},
      {id:'sy019',name:'علبة بصل',category:'سايب',price:10,active:true},
      {id:'sy020',name:'طبق أومليت بيتزا',category:'سايب',price:10,active:true},
      {id:'sy021',name:'طبق طرنشات بصل',category:'سايب',price:10,active:true},
      {id:'sy022',name:'مسقعة',category:'سايب',price:10,active:true},
      {id:'sy023',name:'بابا غنوج',category:'سايب',price:10,active:true},
      {id:'sy024',name:'شكشوكة',category:'سايب',price:10,active:true},
      {id:'sy025',name:'جبنة قديمة',category:'سايب',price:10,active:true},
      {id:'sy026',name:'جبنة قريش',category:'سايب',price:10,active:true},
      {id:'sy027',name:'عيش بلدي صغير',category:'سايب',price:1.5,active:true},
      {id:'sy028',name:'علبة طماطم مخللة',category:'سايب',price:10,active:true},

      // ─── سايب (كانت منوعات) ───
      {id:'mv001',name:'قرص طعمية صغير',category:'سايب',price:1,active:true},
      {id:'mv002',name:'قرص طعمية كبير',category:'سايب',price:4,active:true},
      {id:'mv003',name:'قرص طعميه كيري كبير',category:'سايب',price:10,active:true},
      {id:'mv004',name:'قرص طعمية محشية كبير',category:'سايب',price:5,active:true},
      {id:'mv005',name:'قرص عجة بلدي صغير',category:'سايب',price:15,active:true},
      {id:'mv006',name:'قرص عجة بلدي كبير',category:'سايب',price:25,active:true},
      {id:'mv007',name:'قرص عجة فرنساوي كبير',category:'سايب',price:5,active:true},
      {id:'mv008',name:'بيضة مسلوقة',category:'سايب',price:8,active:true},
      {id:'mv009',name:'بيضه مدحرجه',category:'سايب',price:10,active:true},
      {id:'mv010',name:'عيش شامي',category:'سايب',price:1.25,active:true},
      {id:'mv011',name:'طبق جبنه مقلية',category:'سايب',price:20,active:true},
      {id:'mv012',name:'قرص عين كتكوت',category:'سايب',price:15,active:true},
      {id:'mv013',name:'باكت بطاطس',category:'سايب',price:10,active:true},
      {id:'mv014',name:'باكت شيبسي',category:'سايب',price:10,active:true},
      {id:'mv015',name:'طبق أومليت سادة',category:'سايب',price:15,active:true},
      {id:'mv016',name:'طبق أومليت اباتشي',category:'سايب',price:45,active:true},
      {id:'mv017',name:'طبق أومليت بسطرمة',category:'سايب',price:30,active:true},
      {id:'mv018',name:'طبق أومليت مكس جبن',category:'سايب',price:35,active:true},

      // ─── القسم السوري ───
      {id:'sv001',name:'جبنة مقلية سوري',category:'القسم السوري',price:35,active:true},
      {id:'sv002',name:'بطاطس سوري جبنه رومي',category:'القسم السوري',price:30,active:true},
      {id:'sv003',name:'بطاطس سوري جبنه شيدر',category:'القسم السوري',price:30,active:true},
      {id:'sv004',name:'بطاطس سوري جبنه موتزاريلا',category:'القسم السوري',price:30,active:true},
      {id:'sv005',name:'طعمية سوري',category:'القسم السوري',price:20,active:true},
      {id:'sv006',name:'بطاطس سادة',category:'القسم السوري',price:20,active:true},
      {id:'sv007',name:'بطاطس مكس جبن',category:'القسم السوري',price:35,active:true},

      // ─── كبدة وسجق وحواوشي ───
      {id:'kh001',name:'كبدة اسكندراني بلدي',category:'كبدة وسجق وحواوشي',price:20,active:true},
      {id:'kh002',name:'كبدة اسكندراني فينو',category:'كبدة وسجق وحواوشي',price:25,active:true},
      {id:'kh003',name:'شاورما فراخ سوري',category:'كبدة وسجق وحواوشي',price:70,active:true},
      {id:'kh004',name:'سجق بلدي',category:'كبدة وسجق وحواوشي',price:20,active:true},
      {id:'kh005',name:'استربس',category:'كبدة وسجق وحواوشي',price:85,active:true},
      {id:'kh006',name:'بانيه',category:'كبدة وسجق وحواوشي',price:50,active:true},

      // ─── سندوتشات الحلو ───
      {id:'hl001',name:'حلاوة بالقشطة',category:'سندوتشات الحلو',price:25,active:true},
      {id:'hl002',name:'مربى بالقشطة',category:'سندوتشات الحلو',price:25,active:true},
      {id:'hl003',name:'حلاوة',category:'سندوتشات الحلو',price:20,active:true},
      {id:'hl004',name:'مربى',category:'سندوتشات الحلو',price:20,active:true},
      {id:'hl005',name:'سكلانس',category:'سندوتشات الحلو',price:30,active:true},

      // ─── الإضافات ───
      {id:'ad001',name:'إضافة شيدر',category:'الإضافات',price:5,active:true},
      {id:'ad002',name:'إضافة رومي',category:'الإضافات',price:5,active:true},
      {id:'ad003',name:'إضافة موتزاريلا',category:'الإضافات',price:5,active:true},
      {id:'ad004',name:'إضافة سوسيس',category:'الإضافات',price:10,active:true},
      {id:'ad005',name:'إضافة سجق',category:'الإضافات',price:15,active:true},

      // Current promotion requested by the restaurant.
      {id:'of001',name:'عرض الفطار الشامي (فول + طعمية + بطاطس)',category:'عروض',price:25,active:true}
    ],
    customers: [],
    currentShift: {
      id: 'shift_' + Date.now(),
      startTime: new Date().toISOString(),
      orderCount: 0,
      expenses: []
    },

        orders: [],
    catalogPriceVersion: 1,
    looseCatalogVersion: 2,
    offerCatalogVersion: 2
  };
  normalizeCatalogLabels(catalog);
  if (includeMenu) {
    applyMenuCatalog(catalog, catalog.products.map(product => ({...product})));
    catalog.menuCatalogVersion = MENU_VERSION;
  }
  return catalog;
}

function syncOfferProductPrices(products) {
  const productsById = new Map((products || []).map(product => [String(product.id), product]));
  let changed = false;

  for (const offer of products || []) {
    if (!Array.isArray(offer.offerComponents) || offer.offerComponents.length === 0) continue;
    let total = 0;
    let valid = true;
    for (const componentLine of offer.offerComponents) {
      const component = productsById.get(String(componentLine.id));
      const qty = Math.max(1, Number(componentLine.qty) || 1);
      const price = Number(component && component.price);
      if (!component || !Number.isFinite(price) || price < 0) {
        valid = false;
        break;
      }
      total += price * qty;
    }
    if (!valid) continue;

    total = Math.round((total + Number.EPSILON) * 100) / 100;
    if (Number(offer.price) !== total) {
      offer.price = total;
      changed = true;
    }
  }
  return changed;
}

function ensureData() {
  const f = dataFile();
  const backupMirror = path.join(app.getPath('userData'), 'alwahi-pos-data-backup.json');
  const lastGoodFile = path.join(app.getPath('userData'), 'alwahi-pos-data.last-good.json');
  fs.mkdirSync(path.dirname(f), {recursive: true});
  const existing = recoverSnapshot(f, isDataSnapshot, [backupMirror, lastGoodFile]);
  if (!existing) {
    if (fs.existsSync(f)) {
      const recoveryCopy = `${f}.corrupt-${Date.now()}`;
      fs.copyFileSync(f, recoveryCopy);
      throw new Error(`ملف البيانات تالف أو غير مكتمل ولا توجد نسخة صالحة للاستعادة. احتفظنا بالملف الأصلي في: ${recoveryCopy}`);
    }
    const freshText = JSON.stringify(initialData(), null, 2);
    writeAtomicFileSync(f, freshText, 'initial');
    try { writeAtomicFileSync(backupMirror, freshText, 'initial-backup'); } catch (_) {}
    return;
  }

  // Migration: update old data without overwriting customized settings.
  let changed = false;
  if (replayShiftJournalIntoData(existing)) changed = true;
  const fresh = initialData(false);
  if (!Array.isArray(existing.products)) {
    existing.products = [...fresh.products];
    changed = true;
  }

  // Apply the restaurant naming convention to all existing products and make
  // sure the three bread types are always visible inside the "سايب" section.
  if (migrateRetiredCategories(existing)) changed = true;
  if (normalizeCatalogProductNames(existing)) changed = true;
  if (ensureLooseBreadAvailability(existing, fresh.products)) changed = true;

  // Update the loose-items defaults and bread names without changing prices
  // that staff have customized in the rest of the catalog.
  if ((Number(existing.looseCatalogVersion) || 0) < fresh.looseCatalogVersion) {
    for (const freshProduct of fresh.products.filter(product => product.category === 'سايب')) {
      const existingProduct = existing.products.find(product => String(product.id) === String(freshProduct.id));
      if (!existingProduct) existing.products.push({...freshProduct});
    }
    existing.looseCatalogVersion = fresh.looseCatalogVersion;
    changed = true;
  }

  if (!existing.settings || typeof existing.settings !== 'object' || Array.isArray(existing.settings)) {
    existing.settings = {...fresh.settings};
    changed = true;
  } else {
    const previousPrinterRoutingVersion = Number(existing.settings.printerRoutingVersion) || 1;
    for (const [key, value] of Object.entries(fresh.settings)) {
      if (existing.settings[key] === undefined || existing.settings[key] === null || existing.settings[key] === '') {
        existing.settings[key] = value;
        changed = true;
      }
    }

    // Convert the old default kitchen printer name to the Windows name.
    if (String(existing.settings.kitchenPrinter).trim().toLowerCase() === 'xp-q807k') {
      existing.settings.kitchenPrinter = 'XP-80C';
      changed = true;
    }

    // Reverse the previously assigned printer roles once: the kitchen
    // printer becomes the cashier printer and the cashier printer becomes
    // the kitchen printer. The version marker prevents repeated swapping.
    if (previousPrinterRoutingVersion < 2) {
      const previousCashierPrinter = existing.settings.cashierPrinter;
      existing.settings.cashierPrinter = existing.settings.kitchenPrinter;
      existing.settings.kitchenPrinter = previousCashierPrinter;
      changed = true;
    }
    if (previousPrinterRoutingVersion < 3) {
      existing.settings.kitchenPrinter = 'XP-80(copy3)';
      existing.settings.printerRoutingVersion = 3;
      changed = true;
    }
  }

  if (!Array.isArray(existing.categories)) {
    existing.categories = [...fresh.categories];
    changed = true;
  }
  // Preserve existing orders unless the file is completely new; never reset to empty
  // unless there truly are no orders to preserve.
  if (!Array.isArray(existing.orders)) {
    existing.orders = [];
    changed = true;
  }

  for (const order of existing.orders) {
    if (order && order.paymentMethod === 'محفظة إلكترونية') {
      order.paymentMethod = 'فودافون كاش';
      changed = true;
    }
  }

  if (existing.catalogPriceVersion !== fresh.catalogPriceVersion) {
    // A software update must never replace prices customized by the cashier.
    existing.catalogPriceVersion = fresh.catalogPriceVersion;
    changed = true;
  }

  if (!existing.categories.includes('سايب')) {
    existing.categories.push('سايب');
    changed = true;
  }

  const existingLooseIds = new Set(existing.products.map(product => String(product.id)));
  const existingLooseNames = new Set(
    existing.products
      .filter(product => product.category === 'سايب')
      .map(product => String(product.name || '').trim())
  );

  for (const product of fresh.products.filter(item => item.category === 'سايب')) {
    const id = String(product.id);
    const name = String(product.name || '').trim();
    if (existingLooseIds.has(id) || existingLooseNames.has(name)) continue;
    existing.products.push({...product});
    existingLooseIds.add(id);
    existingLooseNames.add(name);
    changed = true;
  }

  // Add new default offers without deleting or rewriting cashier-managed offers.
  if ((Number(existing.offerCatalogVersion) || 0) < fresh.offerCatalogVersion) {
    const existingOfferIds = new Set(existing.products.map(product => String(product.id)));
    for (const product of fresh.products.filter(item => item.category === 'عروض')) {
      if (!existingOfferIds.has(String(product.id))) existing.products.push({...product});
    }
    if (!existing.categories.includes('عروض')) existing.categories.push('عروض');
    existing.offerCatalogVersion = fresh.offerCatalogVersion;
    changed = true;
  }

  if (!Array.isArray(existing.customers)) {
    existing.customers = [];
    changed = true;
  }

  if (!existing.currentShift || !existing.currentShift.id) {
    // Power-loss safeguard: if unarchived orders exist, restore the active shift
    // around those orders instead of stranding them behind a brand-new empty shift!
    const archivedIds = new Set();
    try {
      const archivePath = shiftsArchiveFile();
      if (fs.existsSync(archivePath)) {
        const archive = JSON.parse(fs.readFileSync(archivePath, 'utf8'));
        if (Array.isArray(archive)) {
          for (const sh of archive) {
            if (sh && sh.id) archivedIds.add(String(sh.id));
          }
        }
      }
    } catch (_) {}

    const unarchivedOrders = (Array.isArray(existing.orders) ? existing.orders : [])
      .filter(order => order && (!order.shiftId || !archivedIds.has(String(order.shiftId))));
    const newestOrderWithShift = unarchivedOrders.find(order => order.shiftId);
    if (newestOrderWithShift) {
      const recoveredShiftId = String(newestOrderWithShift.shiftId);
      const shiftOrders = unarchivedOrders.filter(order => String(order.shiftId || '') === recoveredShiftId);
      const timestamps = shiftOrders
        .map(order => new Date(order.timestamp || 0).getTime())
        .filter(value => Number.isFinite(value) && value > 0);
      const maxNum = shiftOrders.reduce((max, order) => Math.max(max, Number(order.number) || 0), 0);
      const maxTakeawayNum = shiftOrders
        .filter(order => order.mode !== 'delivery')
        .reduce((max, order) => Math.max(max, Number(order.number) || 0), 0);
      const maxDeliveryNum = shiftOrders
        .filter(order => order.mode === 'delivery')
        .reduce((max, order) => Math.max(max, Number(order.number) || 0), 0);
      existing.currentShift = {
        id: recoveredShiftId,
        startTime: timestamps.length ? new Date(Math.min(...timestamps)).toISOString() : new Date().toISOString(),
        orderCount: shiftOrders.length,
        nextOrderNumber: Math.max(1, maxNum + 1),
        nextTakeawayOrderNumber: Math.max(1, maxTakeawayNum + 1),
        nextDeliveryOrderNumber: Math.max(1, maxDeliveryNum + 1),
        expenses: []
      };
      existing.settings.nextOrderNumber = Math.max(1, maxNum + 1);
      existing.settings.nextTakeawayOrderNumber = Math.max(1, maxTakeawayNum + 1);
      existing.settings.nextDeliveryOrderNumber = Math.max(1, maxDeliveryNum + 1);
      recoveryNotice = {
        type: 'recovered-missing-shift',
        recoveredOrders: shiftOrders.length,
        message: `تمت استعادة الوردية النشطة (${shiftOrders.length} طلب) تلقائيًا.`
      };
    } else {
      existing.currentShift = {
        id: 'shift_' + Date.now(),
        startTime: new Date().toISOString(),
        orderCount: 0,
        nextOrderNumber: 1,
        expenses: []
      };
    }
    changed = true;
  }

  if (!Array.isArray(existing.currentShift.expenses)) {
    existing.currentShift.expenses = [];
    changed = true;
  }

  if ((Number(existing.menuCatalogVersion) || 0) < MENU_VERSION) {
    if (applyMenuCatalog(existing, fresh.products)) changed = true;
    existing.menuCatalogVersion = MENU_VERSION;
    changed = true;
  }
  if (normalizeCatalogProductNames(existing)) changed = true;
  if (ensureLooseBreadAvailability(existing, fresh.products)) changed = true;

  if (changed) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFile = `${f}.pre-update-${stamp}`;
    fs.copyFileSync(f, backupFile);
    const updatedText = JSON.stringify(existing, null, 2);
    writeAtomicFileSync(f, updatedText, 'migration');
    try { writeAtomicFileSync(backupMirror, updatedText, 'migration-backup'); } catch (_) {}
  } else {
    // Keep the mirror backup populated even when no migration ran.
    try {
      if (!fs.existsSync(backupMirror)) {
        writeAtomicFileSync(backupMirror, fs.readFileSync(f, 'utf8'), 'mirror-init');
      }
    } catch (_) {}
  }
}

function readData() {
  if (!appDataCache) {
    appDataCache = JSON.parse(fs.readFileSync(dataFile(), 'utf8'));
  }
  return appDataCache;
}

function writeData(data) {
  if (!isDataSnapshot(data)) {
    throw new Error('بيانات الحفظ غير صالحة.');
  }
  const f = dataFile();
  const backupMirror = path.join(app.getPath('userData'), 'alwahi-pos-data-backup.json');
  const lastGoodFile = path.join(app.getPath('userData'), 'alwahi-pos-data.last-good.json');

  const write = dataWriteQueue.then(async () => {
    const previousCache = appDataCache;
    const prevRevision = Number(previousCache && previousCache._saveRevision) || 0;
    const incomingRevision = Number(data._saveRevision) || 0;
    const nextRevision = Math.max(prevRevision, incomingRevision) + 1;
    const savedAt = new Date().toISOString();
    const snapshot = {
      ...data,
      _saveRevision: nextRevision,
      _savedAt: savedAt
    };
    const serialized = JSON.stringify(snapshot, null, 2);

    // 1. Append changes to the durable fsynced journal BEFORE replacing the active snapshot
    recordJournalDiff(previousCache, snapshot, nextRevision);
    // 2. Atomically write primary file with fsync + Windows rename retry
    await writeAtomicFile(f, serialized, 'data');
    // 3. Mirror immediately to secondary backup file (best-effort; primary is already durable)
    await writeAtomicFile(backupMirror, serialized, 'data-backup').catch(error => {
      console.warn('Could not refresh data mirror backup:', error && error.message ? error.message : error);
    });
    // 4. Refresh last-good checkpoint on shift change or every 25 saves
    const shiftChanged = !previousCache || !previousCache.currentShift || !snapshot.currentShift ||
      previousCache.currentShift.id !== snapshot.currentShift.id;
    if (shiftChanged || nextRevision % 25 === 0) {
      await writeAtomicFile(lastGoodFile, serialized, 'last-good').catch(() => {});
    }
    appDataCache = snapshot;
    return true;
  });
  dataWriteQueue = write.catch(() => {});
  return write;
}

function ensureShiftsArchive() {
  const f = shiftsArchiveFile();
  const backupFile = path.join(app.getPath('userData'), 'shifts-archive-backup.json');
  const archive = recoverSnapshot(f, isShiftsArchiveSnapshot, [backupFile]);
  if (archive) return;
  if (!fs.existsSync(f)) {
    const legacyArchive = readValidSnapshot(legacyShiftsArchiveFile(), isShiftsArchiveSnapshot);
    if (legacyArchive) {
      writeAtomicFileSync(f, legacyArchive.text, 'legacy-recovery');
      return;
    }
  }
  if (fs.existsSync(f)) {
    const recoveryCopy = `${f}.corrupt-${Date.now()}`;
    fs.copyFileSync(f, recoveryCopy);
    throw new Error(`أرشيف الورديات تالف ولا توجد نسخة صالحة للاستعادة. احتفظنا بالملف الأصلي في: ${recoveryCopy}`);
  }
  writeAtomicFileSync(f, '[]', 'initial');
}

async function readShiftsArchive() {
  ensureShiftsArchive();

  let archive;
  try {
    archive = JSON.parse(await fs.promises.readFile(shiftsArchiveFile(), 'utf8'));
  } catch (error) {
    throw new Error(`تعذرت قراءة أرشيف الورديات بعد محاولة الاستعادة: ${error.message || String(error)}`);
  }
  if (!Array.isArray(archive)) throw new Error('ملف أرشيف الورديات لا يحتوي على قائمة صالحة.');

  let changed = false;
  for (const shift of archive) {
    for (const order of Array.isArray(shift && shift.orders) ? shift.orders : []) {
      if (order.paymentMethod === 'محفظة إلكترونية') {
        order.paymentMethod = 'فودافون كاش';
        changed = true;
      }
    }
  }
  if (changed) {
    try {
      await writeShiftsArchive(archive);
    } catch (error) {
      console.error('Could not save payment method labels in the shift archive; existing archive data was retained.', error);
    }
  }
  return archive;
}

function writeShiftsArchive(shifts) {
  if (!isShiftsArchiveSnapshot(shifts)) throw new Error('بيانات أرشيف الورديات غير صالحة.');
  ensureShiftsArchive();

  const f = shiftsArchiveFile();
  const serialized = JSON.stringify(shifts, null, 2);
  const write = shiftsWriteQueue.then(async () => {
    await writeAtomicFile(f, serialized, 'archive');
    await writeAtomicFile(
      path.join(app.getPath('userData'), 'shifts-archive-backup.json'),
      serialized,
      'backup'
    ).catch(() => {
      // The archive is already saved; a backup-copy failure should not cancel it.
    });
    return true;
  });
  shiftsWriteQueue = write.catch(() => {});
  return write;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1500,
    height: 950,

    minWidth: 1100,
    minHeight: 720,
    backgroundColor: '#f2f7f6',
    autoHideMenuBar: true,
    fullscreen: true,
    fullscreenable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false
    }
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('Renderer process gone:', details && details.reason);
    if (mainWindow && !mainWindow.isDestroyed()) {
      dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: 'إعادة تحميل الواجهة',
        message: 'تمت إعادة تحميل واجهة الكاشير تلقائيًا. جميع البيانات المحفوظة بأمان.',
        buttons: ['إعادة التحميل']
      }).finally(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.reload();
      });
    }
  });

  const appEntryUrl = pathToFileURL(path.join(__dirname, 'index.html')).href;
  mainWindow.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== appEntryUrl) event.preventDefault();
  });

  mainWindow.loadFile('index.html');
}

function assertStartupAuthenticated(event) {
  if (!startupAuthenticated || !mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('أدخل الرقم السري لفتح النظام أولًا.');
  }
}

app.whenReady().then(() => {
  loadSecuritySettings();
  recoverPendingBackupImport();
  createPreUpdateBackups();
  ensureData();
  appDataCache = JSON.parse(fs.readFileSync(dataFile(), 'utf8'));
  ensureShiftsArchive();

  ipcMain.handle('auth:verify-startup-pin', (event, pin) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return false;
    const normalizedPin = normalizePassword(pin);
    const accepted = normalizedPin === normalizePassword(securitySettings.startupPin);
    if (accepted) startupAuthenticated = true;
    return accepted;
  });

  ipcMain.handle('security:get-settings', event => {
    assertStartupAuthenticated(event);
    return {...securitySettings};
  });

  ipcMain.handle('security:update-settings', (event, updates) => {
    assertStartupAuthenticated(event);
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      throw new Error('بيانات كلمات السر غير صحيحة.');
    }
    const nextSettings = {...securitySettings};
    for (const key of Object.keys(DEFAULT_SECURITY_SETTINGS)) {
      if (updates[key] === undefined) continue;
      if (!isValidPasswordValue(updates[key])) {
        throw new Error('كلمة السر يجب أن تتكون من 1 إلى 10 أرقام.');
      }
      nextSettings[key] = normalizePassword(updates[key]);
    }
    const saved = saveSecuritySettings(nextSettings);
    return {success: true, settings: {...saved}};
  });

  ipcMain.handle('data:load', event => {
    assertStartupAuthenticated(event);
    return readData();
  });
  ipcMain.handle('data:save', (event, data) => {
    assertStartupAuthenticated(event);
    return writeData(data);
  });

  ipcMain.handle('system:recovery-notice', event => {
    assertStartupAuthenticated(event);
    const notice = recoveryNotice;
    recoveryNotice = null;
    return notice;
  });

  ipcMain.handle('app:quit', async event => {
    assertStartupAuthenticated(event);
    await Promise.all([dataWriteQueue, shiftsWriteQueue]);
    quitAfterStorageFlush = true;
    app.quit();
    return true;
  });

  ipcMain.handle('shifts:load', event => {
    assertStartupAuthenticated(event);
    return readShiftsArchive();
  });
  ipcMain.handle('shifts:save', (event, shifts) => {
    assertStartupAuthenticated(event);
    return writeShiftsArchive(shifts);
  });

  ipcMain.handle('shifts:open-folder', event => {
    assertStartupAuthenticated(event);
    ensureShiftsArchive();
    shell.showItemInFolder(shiftsArchiveFile());
    return true;
  });

  ipcMain.handle('printers:list', async event => {
    assertStartupAuthenticated(event);
    const win = BrowserWindow.getFocusedWindow() || mainWindow;
    return win ? win.webContents.getPrintersAsync() : [];
  });

  ipcMain.handle('backup:export', async event => {
    assertStartupAuthenticated(event);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'حفظ نسخة احتياطية',
      defaultPath: `alwahi-pos-backup-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{name:'POS Backup', extensions:['json']}]
    });

    if (result.canceled || !result.filePath) {
      return {canceled:true};
    }

    const backup = {
      backupVersion: 1,
      exportedAt: new Date().toISOString(),
      data: readData(),
      shiftsArchive: await readShiftsArchive()
    };
    await writeAtomicFile(result.filePath, JSON.stringify(backup, null, 2), 'export');
    return {canceled:false, filePath:result.filePath};
  });

  ipcMain.handle('backup:import', async event => {
    assertStartupAuthenticated(event);
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'اختيار النسخة الاحتياطية للاستيراد',
      properties: ['openFile'],
      filters: [{name:'POS Backup', extensions:['json']}]
    });
    if (result.canceled || !result.filePaths || !result.filePaths[0]) {
      return {canceled:true};
    }

    await Promise.all([dataWriteQueue, shiftsWriteQueue]);
    const sourcePath = result.filePaths[0];
    let backup;
    try {
      backup = JSON.parse(await fs.promises.readFile(sourcePath, 'utf8'));
    } catch (error) {
      throw new Error('تعذرت قراءة الملف. تأكد أنه ملف JSON سليم.');
    }

    const restoredData = backup && backup.data;
    const restoredArchive = backup && backup.shiftsArchive;
    if (!backup || !isDataSnapshot(restoredData) ||
        !Array.isArray(restoredData.orders) || !Array.isArray(restoredData.customers) ||
        (restoredArchive !== undefined && !isShiftsArchiveSnapshot(restoredArchive))) {
      throw new Error('محتوى الملف لا يبدو نسخة احتياطية صالحة من النظام. لم تتغير بياناتك.');
    }

    const safeArchive = restoredArchive || [];
    const userDataPath = app.getPath('userData');
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safetyCopy = path.join(userDataPath, `alwahi-pos-before-import-${timestamp}.json`);
    const previousDataText = await fs.promises.readFile(dataFile(), 'utf8');
    await readShiftsArchive();
    const previousArchiveText = await fs.promises.readFile(shiftsArchiveFile(), 'utf8');
    const nextDataText = JSON.stringify(restoredData, null, 2);
    const nextArchiveText = JSON.stringify(safeArchive, null, 2);

    // Keep a complete recovery point before replacing either live data file.
    await writeAtomicFile(safetyCopy, JSON.stringify({
      backupVersion: 1,
      exportedAt: new Date().toISOString(),
      data: JSON.parse(previousDataText),
      shiftsArchive: JSON.parse(previousArchiveText)
    }, null, 2), 'before-import');

    const journalFile = pendingBackupImportFile();
    await writeAtomicFile(journalFile, JSON.stringify({
      format: 1,
      data: restoredData,
      shiftsArchive: safeArchive
    }, null, 2), 'import-journal');
    try {
      await writeAtomicFile(dataFile(), nextDataText, 'import-data');
      await writeAtomicFile(dataBackupFile(), nextDataText, 'import-data-backup').catch(() => {});
      await writeAtomicFile(shiftsArchiveFile(), nextArchiveText, 'import-archive');
      await writeAtomicFile(
        path.join(userDataPath, 'shifts-archive-backup.json'),
        nextArchiveText,
        'import-backup'
      ).catch(() => {});
      await fs.promises.rm(shiftJournalFile(), {force: true}).catch(() => {});
      await fs.promises.rm(journalFile, {force: true});
    } catch (error) {
      try {
        await writeAtomicFile(dataFile(), previousDataText, 'import-rollback-data');
        await writeAtomicFile(shiftsArchiveFile(), previousArchiveText, 'import-rollback-archive');
        await fs.promises.rm(journalFile, {force: true});
        appDataCache = JSON.parse(previousDataText);
      } catch (rollbackError) {
        // Keep the durable journal so the next launch can finish the import.
      }
      throw new Error(`تعذر استيراد النسخة الاحتياطية: ${error.message || String(error)}. تم حفظ نسخة أمان من بياناتك الحالية.`);
    }

    appDataCache = restoredData;
    journalOrderSerializationCache().clear();
    return {canceled:false, safetyCopy};
  });

  // ─────────────────────────────────────────────
  // Printing: select the correct installed printer.
  // ─────────────────────────────────────────────
  ipcMain.handle('print:job', async (event, payload) => {
    let printWin = null;

    try {
      assertStartupAuthenticated(event);
      if (!payload || typeof payload !== 'object') {
        return {
          success: false,
          failureReason: 'بيانات الطباعة غير صحيحة.',
          printerName: ''
        };
      }

      const appData = readData();
      const settings = appData.settings || {};
      // In separate mode, only preparation tickets use the kitchen printer.
      // In single-printer mode, route every receipt to the selected printer.
      const printerKind = payload.kind === 'kitchen' || payload.kind === 'kitchen-update' ? 'kitchen' : 'cashier';
      const useSinglePrinter = settings.printerRoutingMode === 'all';
      const requestedName = String(useSinglePrinter
        ? (settings.allReceiptsPrinter || settings.cashierPrinter)
        : (printerKind === 'kitchen' ? settings.kitchenPrinter : settings.cashierPrinter)
      ).trim();

      const ownerWindow =
        mainWindow && !mainWindow.isDestroyed()
          ? mainWindow
          : null;

      const printers = ownerWindow
        ? await ownerWindow.webContents.getPrintersAsync()
        : [];

      const selectedPrinter = resolvePrinter(printers, requestedName, printerKind);

      if (!selectedPrinter) {
        const available = printers
          .map(printer => printer.name)
          .filter(Boolean);

        return {
          success: false,
          printerName: requestedName,
          failureReason: available.length
            ? `اسم الطابعة "${requestedName || 'غير محدد'}" غير مطابق. الطابعات المتاحة: ${available.join('، ')}`
            : 'لم يتم اكتشاف طابعة. تأكد من توصيلها وتشغيلها وتثبيت تعريفها.'
        };
      }

      printWin = new BrowserWindow({
        show: false,
        width: 320,
        height: 1200,
        useContentSize: true,
        autoHideMenuBar: true,
        backgroundColor: '#ffffff',
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false
        }
      });

      const html = buildReceiptHtml(payload, settings);

      await printWin.loadURL(
        'data:text/html;charset=utf-8,' + encodeURIComponent(html)
      );

      // Wait for fonts, images, and layout stabilization so long orders
      // are measured at their exact full height before printing.
      await printWin.webContents.executeJavaScript(`
        (async () => {
          if (document.fonts && document.fonts.ready) {
            await document.fonts.ready;
          }
          const imgs = [...document.images];
          await Promise.all(imgs.map(img => img.complete
            ? (img.decode ? img.decode().catch(() => {}) : Promise.resolve())
            : new Promise(resolve => {
                img.addEventListener('load', resolve, {once: true});
                img.addEventListener('error', resolve, {once: true});
                setTimeout(resolve, 1500);
              })));
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return true;
        })()
      `);

      const metrics = await printWin.webContents.executeJavaScript(`
        (() => {
          const receipt = document.querySelector('.receipt');
          if (!receipt) {
            return { height: Math.ceil(document.body.scrollHeight || 200) };
          }
          const rect = receipt.getBoundingClientRect();
          const body = document.body;
          const html = document.documentElement;
          return {
            height: Math.ceil(Math.max(
              receipt.scrollHeight,
              receipt.offsetHeight,
              rect.height,
              body ? body.scrollHeight : 0,
              body ? body.offsetHeight : 0,
              html ? html.scrollHeight : 0,
              html ? html.offsetHeight : 0
            ))
          };
        })()
      `);

      const measuredHeightPx = Math.max(120, Math.ceil(Number(metrics.height || 200)));
      // Grow hidden window content height to fit very long receipts without clipping.
      // No upper height cap is applied so orders of any length print completely.
      if (!printWin.isDestroyed()) {
        try {
          printWin.setContentSize(320, Math.max(400, measuredHeightPx + 60));
        } catch (_) {}
      }

      // Convert CSS px (96 dpi) to microns + 12mm bottom cutter clearance, NO max cap.
      const pageHeightMicrons = Math.max(
        40000,
        Math.ceil(measuredHeightPx * 25400 / 96) + 12000
      );

      const result = await new Promise(resolve => {
        printWin.webContents.print(
          {
            silent: true,
            printBackground: true,
            deviceName: selectedPrinter.name,
            margins: {
              marginType: 'none'
            },
            pageSize: {
              width: 80000,
              height: pageHeightMicrons
            }
          },
          (success, failureReason) => {
            resolve({
              success: Boolean(success),
              failureReason: failureReason || '',
              printerName: selectedPrinter.name
            });
          }
        );
      });

      return result;
    } catch (error) {
      return {
        success: false,
        failureReason: error && error.message
          ? error.message
          : String(error),
        printerName: ''
      };
    } finally {
      if (printWin && !printWin.isDestroyed()) {
        printWin.close();
      }
    }
  });

  createWindow();

  app.on('activate', () => {

        if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
}).catch(error => {
  const message = error && error.message ? error.message : String(error);
  dialog.showErrorBox('تعذر فتح بيانات النظام', `${message}\n\nلم يتم استبدال ملف البيانات التالف ببيانات فارغة. راجع ملفات الاستعادة داخل مجلد بيانات النظام.`);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

let quitAfterStorageFlush = false;
app.on('before-quit', event => {
  if (quitAfterStorageFlush) return;
  event.preventDefault();
  Promise.all([dataWriteQueue, shiftsWriteQueue]).finally(() => {
    quitAfterStorageFlush = true;
    app.quit();
  });
});

// Resolve the Windows printer name safely.
function resolvePrinter(printers, requestedName, kind) {
  const list = Array.isArray(printers)
    ? printers.filter((printer) => printer && printer.name)
    : [];

  const requested = String(requestedName || '').trim();

  if (!list.length) {
    return null;
  }

  const normalize = (value) => String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
    .replace(/[()]/g, '');

  // First choice: exact match, ignoring letter case.
  const exact = list.find(
    (printer) => printer.name.trim().toLowerCase() === requested.toLowerCase()
  );

  if (exact) {
    return exact;
  }

  // Second choice: match after removing spaces, hyphens and underscores.
  const normalizedRequested = normalize(requested);

  if (normalizedRequested) {
    const normalizedExact = list.find(
      (printer) => normalize(printer.name) === normalizedRequested
    );

    if (normalizedExact) {
      return normalizedExact;
    }

    // Third choice: a unique partial match.
    const partialMatches = list.filter((printer) => {
      const normalizedPrinter = normalize(printer.name);

      return (
        normalizedPrinter.includes(normalizedRequested) ||
        normalizedRequested.includes(normalizedPrinter)
      );
    });

    if (partialMatches.length === 1) {
      return partialMatches[0];
    }
  }

  // Compatibility with the old XP-Q807K name if Windows reports XP-80C.
  // Only use this fallback when exactly one XP printer is installed.
  if (kind === 'kitchen' && /^(xp|xprinter)/i.test(requested)) {
    const xpPrinters = list.filter(
      (printer) => /(^|\b)(xp|xprinter)(\b|[-_ ])/i.test(printer.name)
    );

    if (xpPrinters.length === 1) {
      return xpPrinters[0];
    }
  }

  // If there is only one printer, it is an unambiguous fallback.
  // Never guess between multiple printers.
  if (list.length === 1) {
    return list[0];
  }

  return null;
}

function toWesternDigits(value = '') {
  return String(value).replace(/[٠-٩۰-۹]/g, (digit) => {
    const code = digit.charCodeAt(0);
    const westernCode = code >= 0x06F0 && code <= 0x06F9
      ? code - 0x06F0
      : code - 0x0660;
    return String(westernCode);
  });
}

function esc(value = '') {
  return toWesternDigits(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[character]));
}

function formatReceiptDate(value) {
  const parsedDate = value ? new Date(value) : new Date();
  const date = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).formatToParts(date);
  const dateParts = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${dateParts.day}/${dateParts.month} ${dateParts.hour}:${dateParts.minute} ${String(dateParts.dayPeriod || '').toLowerCase()}`.trim();
}

function formatReceiptTime12Hour(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM|ص|م))?$/i);
  if (!match) return text;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const period = match[3] ? match[3].toUpperCase() : '';
  if (minute < 0 || minute > 59) return text;
  if (period) {
    if (hour < 1 || hour > 12) return text;
    hour = (hour % 12) + (period === 'PM' || period === 'م' ? 12 : 0);
  } else if (hour < 0 || hour > 23) {
    return text;
  }
  const displayHour = hour % 12 || 12;
  return `${String(displayHour).padStart(2, '0')}:${String(minute).padStart(2, '0')} ${hour >= 12 ? 'م' : 'ص'}`;
}

function buildReceiptHtml(payload, settings) {
  const commonStyles = `
  @page {
    size: 80mm auto;
    margin: 0 !important;
  }

  * {
    box-sizing: border-box !important;
    font-family: Tahoma, Arial, sans-serif !important;
    font-variant-numeric: lining-nums;
  }

  html,
  body {
    width: 80mm !important;
    min-width: 80mm !important;
    max-width: 80mm !important;
    height: auto !important;
    max-height: none !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: visible !important;
    background: #fff;
  }

  body {
    font-family: Tahoma, Arial, sans-serif;
    font-size: 11.5px;
    line-height: 1.15;
    color: #000;
    direction: rtl;
  }

  .receipt {
    display: block;
    width: 70mm !important;
    min-width: 70mm !important;
    max-width: 70mm !important;
    height: auto !important;
    max-height: none !important;
    margin: 0 auto !important;
    transform: translateX(-5.5mm) !important;
    padding: 0 0 2px 0 !important;
    direction: rtl;
    text-align: right;
    overflow: visible !important;
    overflow-wrap: break-word;
  }

  .receipt > :first-child {
    margin-top: 0 !important;
    padding-top: 0 !important;
  }

  .receipt * {
    box-sizing: border-box !important;
    max-width: 100%;
    min-width: 0;
  }

  .receipt-brand {
    width: 100%;
    margin: 0 auto 2px;
    text-align: center;
    line-height: 1;
  }

  .receipt-brand-seal {
    display: block;
    width: 76px;
    height: 52px;
    max-width: 100%;
    object-fit: contain;
    margin: 0 auto;
  }

  .receipt-compact-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    width: 100%;
    margin: 0 0 2px 0;
    padding: 0 0 2px 0;
    border-bottom: 1.5px solid #000;
  }

  .receipt-compact-header .receipt-brand-seal {
    width: 46px;
    height: 36px;
    margin: 0;
    flex: 0 0 auto;
  }

  .receipt-compact-order {
    flex: 1 1 auto;
    text-align: center;
    line-height: 1.05;
  }

  .receipt-compact-order strong {
    display: block;
    font-size: 21px;
    font-weight: 900;
    color: #000;
    line-height: 1;
  }

  .receipt-compact-order span {
    display: inline-block;
    font-size: 11px;
    font-weight: 900;
    margin-top: 1px;
  }

  h2 {
    width: 100%;
    text-align: center;
    font-size: 15px;
    line-height: 1.1;
    margin: 0 0 2px;
    overflow-wrap: anywhere;
  }

  p {
    margin: 1px 0;
    white-space: normal;
    overflow-wrap: anywhere;
    word-break: normal;
  }

  .center { text-align: center; }
  .bold { font-weight: bold; }
  .big { font-size: 14px; font-weight: bold; }
  .total { font-size: 14.5px; font-weight: 900; }

  .line {
    border-top: 1px dashed #222;
    height: 0;
    margin: 2px 0;
  }

  .receipt-meta-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    column-gap: 4px;
    row-gap: 1px;
    margin: 1px 0 2px;
    padding: 2px 3px;
    border: 1px solid #333;
    border-radius: 3px;
  }

  .receipt-meta-item {
    display: flex;
    align-items: baseline;
    gap: 2px;
    min-width: 0;
    padding: 0;
    border-bottom: 1px dotted #ccc;
    font-size: 10px;
    line-height: 1.15;
  }

  .receipt-meta-item.is-wide {
    grid-column: 1 / -1;
  }

  .receipt-meta-item strong { flex: 0 0 auto; white-space: nowrap; }
  .receipt-meta-item span { min-width: 0; overflow-wrap: anywhere; }

  .receipt .receipt-date-item { gap: 2px; font-size: 9px; line-height: 1.1; white-space: nowrap; }
  .receipt .receipt-date-item span { white-space: nowrap; overflow-wrap: normal; }

  .receipt-order-number {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 100%;
    margin: 0 0 2px 0;
    padding: 1px 2px 2px 2px;
    text-align: center;
    line-height: 1.05;
    border-bottom: 1.5px solid #000;
  }

  .receipt-order-number span { font-size: 10px; font-weight: 800; }
  .receipt-order-number strong { font-size: 24px; font-weight: 900; letter-spacing: .5px; line-height: 1.05; }

  .receipt-followup-head {
    margin: 0 0 3px 0;
    padding: 1px 2px 3px 2px;
    border-bottom: 2px solid #000;
  }

  .receipt-followup-head strong {
    font-size: 22px;
    font-weight: 900;
    line-height: 1.15;
  }

  .receipt-notes {
    margin: 2px 0;
    padding: 2px 4px;
    border: 1px solid #000;
    border-radius: 3px;
    font-size: 11px;
    font-weight: 800;
    line-height: 1.15;
    overflow-wrap: anywhere;
  }

  .receipt-totals-compact {
    margin: 2px 0;
    padding: 2px 3px;
    border: 1px solid #000;
    border-radius: 3px;
    font-size: 11px;
  }

  .receipt-totals-inline {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 2px 6px;
    font-size: 10.5px;
    line-height: 1.2;
  }

  .receipt-grand-inline {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-top: 2px;
    padding-top: 2px;
    border-top: 1px dashed #333;
    font-size: 14px;
    font-weight: 900;
  }

  table {
    width: 100% !important;
    table-layout: fixed !important;
    border-collapse: collapse;
    border-spacing: 0;
    direction: rtl;
    margin: 2px 0;
    border: 1px solid #000;
    overflow: visible !important;
    height: auto !important;
    max-height: none !important;
  }

  thead { display: table-header-group; }
  tbody { display: table-row-group; }

  th,
  td {
    padding: 2px 3px;
    text-align: right;
    vertical-align: top;
    white-space: normal !important;
    overflow-wrap: anywhere;
    word-break: break-word;
    border: 1px solid #666;
    line-height: 1.15;
  }

  th {
    padding: 2px 2px;
    background: #eaeaea;
    border-bottom: 1.5px solid #000;
    font-size: 10px;
    font-weight: 900;
    text-align: center;
  }

  tbody tr:nth-child(even) td {
    background: #f5f5f5;
  }

  .items-table td {
    font-weight: 700;
  }

  .items-table tr {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  .expense-receipt-table th:first-child,
  .expense-receipt-table td:first-child {
    width: 34%;
    text-align: center;
    font-weight: 900;
  }

  .receipt-quantity-value { font-size: 14px; font-weight: 900; line-height: 1.05; }
  .receipt-item-value { font-size: 11px; font-weight: 800; line-height: 1.15; }
  .receipt-item-note { font-size: 10px; font-weight: 700; color: #000; }

  .items-table th:nth-child(1),
  .items-table td:nth-child(1) {
    width: 14%;
    text-align: center;
    font-weight: 900;
  }

  .items-table th:nth-child(2),
  .items-table td:nth-child(2) {
    width: 66%;
    text-align: right;
  }

  .items-table th:nth-child(3),
  .items-table td:nth-child(3) {
    width: 20%;
    text-align: center;
    font-weight: 900;
  }

  .kitchen-only .items-table td {
    padding: 2.5px 3px;
  }

  .kitchen-only .receipt-quantity-value {
    font-size: 15px;
  }

  .kitchen-only .receipt-item-value {
    font-size: 12px;
    font-weight: 900;
  }

  .kitchen-only .receipt-item-note {
    font-size: 11px;
    font-weight: 800;
  }

  .action-badge-add,
  .action-badge-remove {
    display: inline-block;
    font-size: 11px;
    font-weight: 900;
    padding: 1px 3px;
    border-radius: 2px;
  }

  .action-badge-add {
    border: 1px solid #000;
  }

  .action-badge-remove {
    background: #000;
    color: #fff;
  }

  .receipt-update-lines {
    display: flex;
    flex-direction: column;
    gap: 1px;
    margin: 3px 0;
    padding: 2px 3px;
    border: 1.5px solid #000;
    border-radius: 3px;
  }

  .receipt-update-line {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: flex-start;
    gap: 2px 4px;
    padding: 2px 1px;
    border-bottom: 1px dotted #888;
    font-size: 13px;
    line-height: 1.2;
    overflow-wrap: anywhere;
  }

  .receipt-update-line:last-child {
    border-bottom: 0;
  }

  .receipt-update-action {
    font-weight: 900;
    font-size: 13px;
    white-space: nowrap;
  }

  .receipt-update-line .receipt-quantity-value,
  .receipt-update-line .receipt-item-value {
    font-size: 13px;
    font-weight: 900;
  }

  .update-line-remove {
    color: #000;
  }

  .update-line-remove .receipt-update-action {
    padding: 0 3px;
    background: #000;
    color: #fff;
    border-radius: 2px;
  }

  .update-no-changes {
    padding: 4px 0;
    font-size: 12px;
  }

  .row {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 2mm;
    width: 100%;
    padding: 2px 0;
    border-bottom: 1px dotted #aaa;
    font-size: 11px;
  }

  .row span:first-child { flex: 1 1 0; overflow-wrap: anywhere; }
  .row span:last-child { flex: 0 1 auto; text-align: left; overflow-wrap: anywhere; }

  .total-box {
    width: 100%;
    border: 1.5px solid #000;
    padding: 4px;
    margin: 4px 0;
    text-align: center;
    font-size: 14.5px;
    font-weight: 900;
    overflow-wrap: anywhere;
  }

  .report .row {
    padding: 3px 3px;
    font-weight: 700;
  }

  .report .row:nth-of-type(even) {
    background: #f3f3f3;
  }

  .receipt.courier-settlement {
    width: 76mm !important;
    min-width: 76mm !important;
    max-width: 76mm !important;
    transform: none !important;
  }

  .courier-settlement .receipt-followup-head strong {
    font-size: 20px;
  }

  .settlement-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 3px 10px;
    margin: 4px 0;
    padding: 5px 5px;
    border: 1px solid #000;
    border-radius: 3px;
    font-size: 12.5px;
    line-height: 1.3;
  }

  .settlement-table th,
  .settlement-table td {
    padding: 5px 4px !important;
    vertical-align: middle;
    font-size: 12.5px;
    line-height: 1.25;
  }

  .settlement-table th:nth-child(1),
  .settlement-table td:nth-child(1) {
    width: 19%;
    text-align: center;
    font-weight: 900;
    white-space: nowrap !important;
  }

  .settlement-table th:nth-child(2),
  .settlement-table td:nth-child(2) {
    width: 57%;
    text-align: right;
    font-weight: 700;
    overflow-wrap: anywhere;
  }

  .settlement-table th:nth-child(3),
  .settlement-table td:nth-child(3) {
    width: 24%;
    text-align: center;
    font-weight: 900;
    white-space: nowrap !important;
  }

  .settlement-grand {
    margin-top: 5px;
    padding: 8px 5px;
    border: 1.5px solid #000;
    font-size: 17px;
  }
  `;

  const logoData = typeof getLogoBase64 === 'function'
    ? getLogoBase64()
    : fs.readFileSync(path.join(__dirname, 'logo.jpg')).toString('base64');
  const logoImgTag = logoData
    ? `<img class="receipt-brand-seal" src="data:image/jpeg;base64,${logoData}" alt="شعار مطاعم الواحي">`
    : '';
  const brandHeader = logoImgTag
    ? `<header class="receipt-brand">${logoImgTag}</header>`
    : '';

  if (payload.kind === 'expenses-report') {
    const expenses = Array.isArray(payload.expenses) ? payload.expenses : [];
    const rows = expenses.map(expense => `
      <tr><td>${money(expense.amount)} ${esc(settings.currency)}</td><td>${esc(expense.description || 'مصروف')}</td></tr>
    `).join('') || '<tr><td colspan="2" class="center">لا توجد مصاريف مسجلة</td></tr>';
    const shiftTotal = Number(payload.shiftTotal) || 0;
    const expenseTotal = Number(payload.expenseTotal) || 0;
    const remaining = Number.isFinite(Number(payload.remaining)) ? Number(payload.remaining) : Math.max(0, shiftTotal - expenseTotal);
    const khawarij = Number.isFinite(Number(payload.khawarij)) ? Number(payload.khawarij) : Math.max(0, expenseTotal - shiftTotal);
    return `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${commonStyles}</style></head>
<body><main class="receipt report">
${brandHeader}
<p class="center bold">ملخص الوردية والمصاريف</p>
<div class="line"></div>
${payload.shiftNumber ? `<div class="receipt-order-number"><span>رقم الوردية</span><strong>#${esc(payload.shiftNumber)}</strong></div>` : ''}
<p>تاريخ التقرير: ${esc(formatReceiptDate(new Date()))}</p>
${payload.startTime ? `<p>بداية الوردية: ${esc(formatReceiptDate(payload.startTime))}</p>` : ''}
<div class="line"></div>
<div class="row"><span>إجمالي الوردية:</span><span class="bold">${money(shiftTotal)} ${esc(settings.currency)}</span></div>
<div class="row"><span>إجمالي المصاريف:</span><span class="bold">${money(expenseTotal)} ${esc(settings.currency)}</span></div>
<div class="row"><span>المتبقي من الوردية:</span><span class="bold">${money(remaining)} ${esc(settings.currency)}</span></div>
${khawarij > 0 ? `<div class="row"><span>خوارج من الورديات السابقة:</span><span class="bold">${money(khawarij)} ${esc(settings.currency)}</span></div>` : ''}
<div class="line"></div>
<p class="center bold">تفاصيل المصاريف</p>
<table class="expense-receipt-table"><thead><tr><th>المبلغ</th><th>البيان</th></tr></thead><tbody>${rows}</tbody></table>
<p class="center" style="font-size:9.5px;margin-top:3px">الخوارج هي قيمة المصروفات التي تجاوزت إجمالي مبيعات هذه الوردية.</p>
</main></body></html>`;
  }

  if (payload.kind === 'shift-report') {
    const legacyPaymentTotal = Number.isFinite(Number(payload.legacyPaymentTotal))
      ? Number(payload.legacyPaymentTotal)
      : Number(payload.cardTotal || 0) + Number(payload.creditTotal || 0);
    return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>${commonStyles}</style>
</head>
<body>
<main class="receipt report">
${brandHeader}
<p class="center bold">تقرير تقفيل وردية الكاشير</p>
<div class="line"></div>
${payload.shiftNumber ? `<div class="receipt-order-number"><span>رقم الوردية</span><strong>#${esc(payload.shiftNumber)}</strong></div>` : ''}
<p>وقت التقرير: ${esc(formatReceiptDate(new Date()))}</p>
<p>تاريخ فتح الوردية: ${esc(payload.startTime ? formatReceiptDate(payload.startTime) : '—')}</p>
<p>وقت إغلاق الوردية: ${esc(payload.endTime ? formatReceiptDate(payload.endTime) : '—')}</p>
<div class="line"></div>
<div class="row"><span>إجمالي عدد الطلبات:</span><span class="bold">${payload.orderCount || 0}</span></div>
<div class="row"><span>طلبات تيك أواي:</span><span>${payload.takeawayCount || 0} (${money(payload.takeawayTotal)} ${esc(settings.currency)})</span></div>
<div class="row"><span>طلبات دليفري:</span><span>${payload.deliveryCount || 0} (${money(payload.deliveryTotal)} ${esc(settings.currency)})</span></div>
<div class="line"></div>
<div class="row"><span>النقدية (كاش):</span><span class="bold">${money(payload.cashTotal)} ${esc(settings.currency)}</span></div>
<div class="row"><span>فودافون كاش:</span><span>${money(payload.walletTotal)} ${esc(settings.currency)}</span></div>
${legacyPaymentTotal > 0 ? `<div class="row"><span>مدفوعات سابقة:</span><span>${money(legacyPaymentTotal)} ${esc(settings.currency)}</span></div>` : ''}
<div class="total-box">إجمالي إيراد الوردية: ${money(payload.grandTotal)} ${esc(settings.currency)}</div>
${payload.expenseTotal !== undefined ? `
<div class="row"><span>إجمالي المصاريف:</span><span>${money(payload.expenseTotal)} ${esc(settings.currency)}</span></div>
<div class="row"><span>المتبقي بعد المصاريف:</span><span class="bold">${money(payload.remaining)} ${esc(settings.currency)}</span></div>
${Number(payload.khawarij) > 0 ? `<div class="row"><span>خوارج من الورديات السابقة:</span><span class="bold">${money(payload.khawarij)} ${esc(settings.currency)}</span></div>` : ''}
` : ''}
</main>
</body>
</html>`;
  }

  if (payload.kind === 'shift-items-report') {
    const rows = (payload.items || []).map(item => `
      <div class="row"><span>${esc(item.name)} × ${Number(item.qty) || 0}</span><span>${money(item.total)} ${esc(settings.currency)}</span></div>
    `).join('') || '<p class="center">لا توجد مبيعات في الوردية</p>';
    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>${commonStyles}</style></head><body>
      <main class="receipt report">${brandHeader}<p class="center bold">تفاصيل المنتجات المباعة خلال الوردية</p>
      <div class="line"></div><p>وقت الطباعة: ${esc(formatReceiptDate(new Date()))}</p>${rows}
      <div class="total-box">إجمالي المنتجات: ${money(payload.grandTotal)} ${esc(settings.currency)}</div></main></body></html>`;
  }

  // ── 1) KITCHEN RECEIPT (Strictly: centered Order #, Quantity - Item+Note - Price, zero top margin) ──
  if (payload.kind === 'kitchen') {
    const kitchenRows = (payload.items || []).map(item => {
      const displayName = String(item.name || '');
      const noteHtml = item.note ? ` <span class="receipt-item-note">(${esc(item.note)})</span>` : '';
      return `
      <tr>
        <td><span class="receipt-quantity-value">${esc(item.qty ?? 0)}</span></td>
        <td><span class="receipt-item-value">${esc(displayName)}</span>${noteHtml}</td>
        <td><span class="receipt-item-value">${money(Number(item.price || 0) * Number(item.qty || 0))}</span></td>
      </tr>`;
    }).join('');
    return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>${commonStyles}</style>
</head>
<body>
<main class="receipt kitchen kitchen-only">
<div class="receipt-order-number"><strong>#${esc(payload.number || '—')}</strong></div>
<table class="items-table">
  <thead>
    <tr>
      <th>الكمية</th>
      <th>الصنف</th>
      <th>السعر</th>
    </tr>
  </thead>
  <tbody>${kitchenRows}</tbody>
</table>
</main>
</body>
</html>`;
  }

  // ── 2) ORDER ADDITION / MODIFICATION RECEIPT ("تابع (رقم)" + changed items ONLY as "تزويد/ الكمية الصنف" and "حذف/ الكمية الصنف") ──
  if (payload.kind === 'kitchen-update') {
    const additions = Array.isArray(payload.additions) ? payload.additions : [];
    const removals = Array.isArray(payload.removals) ? payload.removals : [];
    const changeRows = [
      ...additions.map(item => ({item, actionLabel: 'تزويد/', lineClass: 'update-line-add'})),
      ...removals.map(item => ({item, actionLabel: 'حذف/', lineClass: 'update-line-remove'}))
    ].map(({item, actionLabel, lineClass}) => {
      const noteHtml = item.note ? ` <span class="receipt-item-note">(${esc(item.note)})</span>` : '';
      return `
      <div class="receipt-update-line ${lineClass}">
        <span class="receipt-update-action">${actionLabel}</span>
        <span class="receipt-quantity-value">${esc(item.qty ?? 0)}</span>
        <span class="receipt-item-value">${esc(item.name || '')}</span>${noteHtml}
      </div>`;
    }).join('');

    return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>${commonStyles}</style>
</head>
<body>
<main class="receipt kitchen kitchen-only kitchen-update">
<div class="receipt-order-number receipt-followup-head"><strong>تابع (${esc(payload.number || '—')})</strong></div>
${changeRows
  ? `<div class="receipt-update-lines">${changeRows}</div>`
  : `<p class="center bold update-no-changes">تعديل بيانات الطلب</p>`}
${payload.notes ? `<div class="receipt-notes"><strong>ملاحظات:</strong> ${esc(payload.notes)}</div>` : ''}
</main>
</body>
</html>`;
  }

  // ── 2.5) COURIER SETTLEMENT SHEET (all orders in one compact row each + grand total) ──
  if (payload.kind === 'courier-settlement') {
    const settlementOrders = Array.isArray(payload.orders) ? payload.orders : [];
    const calculatedTotal = settlementOrders.reduce((sum, order) => sum + Number(order.total || 0), 0);
    const settlementTotal = Number.isFinite(Number(payload.total)) ? Number(payload.total) : calculatedTotal;
    const settlementRows = settlementOrders.map(order => `
      <tr>
        <td>#${esc(order.number || '—')}</td>
        <td>${esc(order.address || 'بدون عنوان')}</td>
        <td>${money(order.total)} ${esc(settings.currency)}</td>
      </tr>`).join('') || '<tr><td colspan="3" class="center">لا توجد طلبات</td></tr>';

    return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>${commonStyles}</style>
</head>
<body>
<main class="receipt customer courier-settlement">
<div class="receipt-order-number receipt-followup-head"><strong>كشف حساب الطيار</strong></div>
<div class="settlement-meta">
  <div><strong>المندوب:</strong> ${esc(payload.courierName || '—')}</div>
  <div><strong>عدد الطلبات:</strong> ${settlementOrders.length}</div>
  <div><strong>التاريخ:</strong> ${esc(formatReceiptDate(payload.generatedAt || new Date()))}</div>
</div>
<table class="settlement-table">
  <thead>
    <tr>
      <th>رقم الأوردر</th>
      <th>العنوان</th>
      <th>الإجمالي</th>
    </tr>
  </thead>
  <tbody>${settlementRows}</tbody>
</table>
<div class="receipt-grand-inline settlement-grand">
  <span>إجمالي الفاتورة</span>
  <span>${money(settlementTotal)} ${esc(settings.currency)}</span>
</div>
</main>
</body>
</html>`;
  }

  // ── 3) DELIVERY COURIER & CUSTOMER RECEIPTS (All data preserved, compact layout, zero top margin) ──
  const isCourier = payload.kind === 'courier';
  const isDelivery = payload.mode === 'delivery' || isCourier;
  const rows = (payload.items || []).map(item => {
    const noteHtml = item.note ? ` <span class="receipt-item-note">(${esc(item.note)})</span>` : '';
    return `
    <tr>
      <td><span class="receipt-quantity-value">${esc(item.qty ?? 0)}</span></td>
      <td><span class="receipt-item-value">${esc(item.name || '')}</span>${noteHtml}</td>
      <td><span class="receipt-item-value">${money(Number(item.price || 0) * Number(item.qty || 0))}</span></td>
    </tr>`;
  }).join('');
  const totalQuantity = (payload.items || []).reduce((sum, item) => sum + (Number(item.qty) || 0), 0);
  const typeLabel = isDelivery ? 'دليفري' : 'تيك أواي';
  const storedPaymentMethod = String(payload.paymentMethod || 'نقدي').trim();
  const receiptPaymentMethod = storedPaymentMethod === 'محفظة إلكترونية'
    ? 'فودافون كاش'
    : storedPaymentMethod === 'نقدي' || storedPaymentMethod === 'فودافون كاش'
      ? storedPaymentMethod
      : 'طريقة دفع سابقة';

  const metadata = [];
  if (isDelivery) {
    metadata.push(['التاريخ', esc(formatReceiptDate(payload.timestamp || payload.date)), false]);
    metadata.push(['الدفع', esc(receiptPaymentMethod), false]);
    metadata.push(['العميل', esc(payload.customerName || '—'), false]);
    metadata.push(['الهاتف', esc(payload.phone || '—'), false]);
    metadata.push(['العنوان', esc(payload.address || '—'), true]);
    if (payload.arrivalTime) metadata.push(['الوصول', esc(formatReceiptTime12Hour(payload.arrivalTime)), false]);
    if (payload.courierName) metadata.push(['المندوب', esc(payload.courierName), false]);
  } else {
    // Takeaway receipt is intentionally compact: order number, item lines,
    // quantities, prices, and the final total only.
  }

  const metadataHtml = metadata.map(([label, value, isWide]) =>
    `<div class="receipt-meta-item${isWide ? ' is-wide' : ''}${label === 'التاريخ' ? ' receipt-date-item' : ''}"><strong>${label}:</strong><span>${value}</span></div>`
  ).join('');

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>${commonStyles}</style>
</head>
<body>
<main class="receipt customer has-prices">
<div class="receipt-compact-header">
  ${logoImgTag}
  <div class="receipt-compact-order receipt-order-number" style="border:0;margin:0;padding:0;">
    <strong>#${esc(payload.number || '—')}</strong>
    <span>${isCourier ? 'إيصال مندوب الدليفري' : esc(typeLabel)}</span>
  </div>
</div>
<div class="receipt-meta-grid">${metadataHtml}</div>
<table class="items-table">
  <thead>
    <tr>
      <th>الكمية</th>
      <th>الصنف</th>
      <th>السعر</th>
    </tr>
  </thead>
  <tbody>${rows}</tbody>
</table>
  ${isDelivery && payload.notes ? `<div class="receipt-notes"><strong>ملاحظات:</strong> ${esc(payload.notes)}</div>` : ''}
<div class="receipt-totals-compact">
  ${isDelivery ? `<div class="receipt-totals-inline">
    <span><strong>القطع:</strong> ${totalQuantity}</span>
    <span><strong>الأصناف:</strong> ${money(payload.subtotal)} ${esc(settings.currency)}</span>
    <span><strong>التوصيل:</strong> ${money(payload.deliveryFee)} ${esc(settings.currency)}</span>
  </div>` : ''}
  <div class="receipt-grand-inline">
    <span>${isDelivery ? 'الإجمالي شامل التوصيل:' : 'الإجمالي الكلي:'}</span>
    <span>${money(payload.total)} ${esc(settings.currency)}</span>
  </div>
</div>
${settings.receiptFooter ? `<p class="center" style="font-size:9.5px;margin:2px 0 0;">${esc(settings.receiptFooter)}</p>` : ''}
</main>
</body>
</html>`;
}

function money(value) {
  return Number(value || 0).toFixed(2).replace(/\.00$/, '');
}
