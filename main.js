const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const CONFIG = require('./config');
const core = require('./src/launcher-core');
const { pingServer } = require('./src/ping');
const anticheat = require('./src/anticheat');
const updater = require('./src/updater');
const content = require('./src/mods-api');
const USER_DIRS = ['config', 'resourcepacks', 'shaderpacks', 'mods', 'saves'];
const CF_KEY_RE = /^[A-Za-z0-9$._/+=-]{0,200}$/;
const PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const ACCENT_RE = /^#[0-9a-fA-F]{6}$/;
const SOURCES = ['modrinth', 'curseforge'];
const TYPES = ['mod', 'resourcepack'];
function ensureUserDirs() {
  for (const d of USER_DIRS) fs.mkdirSync(path.join(GAME_DIR, d), { recursive: true });
}

const ROOT = path.join(app.getPath('appData'), '.CMLauncher');
const GAME_DIR = path.join(ROOT, 'game');
const SETTINGS_FILE = path.join(ROOT, 'settings.json');
const NICK_RE = /^[A-Za-z0-9_]{3,16}$/;
const MOD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const JVM_ARG_RE = /^-[A-Za-z0-9_+\-=:.,]+$/;
const MEM_ARG_RE = /^-Xm[sx]/; // память задаётся ползунком, а не флагами
const VERSION_RE = /^[0-9A-Za-z._+-]{0,32}$/;
const BUNDLED_RE = /^[A-Za-z0-9._-]+\.jar$/;
const HOST_RE = /^[A-Za-z0-9._-]+(:[0-9]{1,5})?$/;
const bundledDir = app.isPackaged
    ? path.join(process.resourcesPath, 'bundled-mods')
    : path.join(__dirname, 'bundled-mods');
const bundledGameDir = app.isPackaged
    ? path.join(process.resourcesPath, 'bundled-game')
    : path.join(__dirname, 'bundled-game');

let win = null;
let running = false;

function maxRamMb() {
  // не больше ~75% всей памяти машины, кратно 512 МБ
  return Math.max(2048, Math.floor((os.totalmem() / 1048576) * 0.75 / 512) * 512);
}

function defaultSettings() {
  return {
    nickname: '',
    ramMb: CONFIG.defaultRamMb,
    jvmArgs: [...(CONFIG.defaultJvmArgs || [])],
    gameVersion: '',
    mods: {},
    curseforgeKey: '',
    theme: 'dark',
    accent: '#1bd96a',
    installed: [],
  };
}

function clampRam(mb) {
  const n = Math.round(Number(mb));
  if (!Number.isFinite(n)) return null;
  return Math.max(1024, Math.min(maxRamMb(), n));
}

function loadSettings() {
  const defaults = defaultSettings();
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    const s = { ...defaults, ...(raw || {}) };
    s.mods = { ...defaults.mods, ...(raw && raw.mods) };
    const ram = clampRam(s.ramMb);
    s.ramMb = ram ?? clampRam(defaults.ramMb) ?? 4096;
    s.jvmArgs = Array.isArray(s.jvmArgs)
        ? [...new Set(s.jvmArgs.map((x) => String(x).trim()).filter((x) => JVM_ARG_RE.test(x)))]
        : [...(CONFIG.defaultJvmArgs || [])];
    s.gameVersion = typeof s.gameVersion === 'string' ? s.gameVersion.trim() : '';
    s.nickname = typeof s.nickname === 'string' ? s.nickname.trim() : '';
    if (s.nickname && !NICK_RE.test(s.nickname)) s.nickname = '';
    s.theme = s.theme === 'light' ? 'light' : 'dark';
    s.accent = typeof s.accent === 'string' && ACCENT_RE.test(s.accent) ? s.accent.toLowerCase() : defaults.accent;
    s.installed = Array.isArray(s.installed)
        ? s.installed.filter((x) => x && typeof x.file === 'string' && TYPES.includes(x.type) && typeof x.enabled === 'boolean')
        : [];
    s.curseforgeKey = typeof s.curseforgeKey === 'string' && CF_KEY_RE.test(s.curseforgeKey) ? s.curseforgeKey : '';
    return s;
  } catch {
    // файла нет или он повреждён — берём настройки по умолчанию
    return defaults;
  }
}

function saveSettings(s) {
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2));
}

async function loadCatalog() {
  if (CONFIG.catalogUrl) {
    try {
      const r = await fetch(CONFIG.catalogUrl, { signal: AbortSignal.timeout(5000) });
      if (r.ok) return await r.json();
    } catch { /* берём встроенный */ }
  }
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'mods-catalog.json'), 'utf8'));
}

const isEnabled = (mod, settings) =>
    mod.required || (settings.mods[mod.id] ?? mod.default !== false);

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 760, minWidth: 1000, minHeight: 640,
    icon: path.join(__dirname, 'icon.ico'),
    frame: false, transparent: false, backgroundColor: '#16181c', resizable: true, show: false,
    title: CONFIG.serverName,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
}

if (!app.requestSingleInstanceLock()) app.quit();
app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());

const send = (ch, data) => win && !win.isDestroyed() && win.webContents.send(ch, data);

ipcMain.on('win:min', () => win.minimize());
ipcMain.on('win:max', () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
ipcMain.on('win:close', () => win.close());

ipcMain.handle('state:get', async () => {
  const settings = loadSettings();
  const catalog = await loadCatalog();
  const effVersion = settings.gameVersion || CONFIG.minecraftVersion;
  const mods = catalog.mods.map((m) => ({
    id: m.id, name: m.name, description: m.description || '',
    required: !!m.required, enabled: isEnabled(m, settings),
  }));
  return {
    server: { name: CONFIG.serverName, description: CONFIG.description, version: effVersion },
    settings: {
      nickname: settings.nickname,
      ramMb: settings.ramMb,
      jvmArgs: settings.jvmArgs,
      gameVersion: settings.gameVersion,
      curseforgeKey: settings.curseforgeKey,
      theme: settings.theme,
      accent: settings.accent,
    },
    mods,
    maxRamMb: maxRamMb(),
    baseJvmArgs: [...(CONFIG.baseJvmArgs || [])],
    appVersion: app.getVersion(),
  };
});

ipcMain.handle('nick:set', (_e, nick) => {
  nick = String(nick || '').trim();
  if (!NICK_RE.test(nick)) {
    return { ok: false, error: 'Ник: 3–16 символов, только латиница, цифры и _' };
  }
  const s = loadSettings();
  s.nickname = nick;
  saveSettings(s);
  return { ok: true, nickname: nick };
});

ipcMain.handle('ram:set', (_e, mb) => {
  const ram = clampRam(mb);
  if (ram == null) return { ok: false, error: `Память: укажи число от 1024 МБ (макс. ${maxRamMb()} МБ)` };
  const s = loadSettings();
  s.ramMb = ram;
  saveSettings(s);
  return { ok: true, ramMb: ram };
});

ipcMain.handle('jvm:set', (_e, args) => {
  const list = (Array.isArray(args) ? args : []).map((x) => String(x).trim()).filter(Boolean);
  const valid = (x) => JVM_ARG_RE.test(x) && !MEM_ARG_RE.test(x);
  const jvmArgs = [...new Set(list.filter(valid))];
  const rejected = list.filter((x) => !valid(x));
  const s = loadSettings();
  s.jvmArgs = jvmArgs;
  saveSettings(s);
  return { ok: true, jvmArgs, rejected };
});

ipcMain.handle('version:set', (_e, v) => {
  const ver = String(v || '').trim();
  if (!VERSION_RE.test(ver)) return { ok: false, error: 'Версия: только цифры, буквы и . _ + -' };
  const s = loadSettings();
  s.gameVersion = ver;
  saveSettings(s);
  return { ok: true, gameVersion: s.gameVersion };
});

ipcMain.handle('mod:toggle', (_e, id, on) => {
  const key = String(id || '');
  if (!MOD_ID_RE.test(key)) return { ok: false, error: 'Неверный идентификатор мода' };
  const s = loadSettings();
  s.mods[key] = !!on;
  saveSettings(s);
  return { ok: true };
});

ipcMain.handle('ping', async () => {
  const addr = String(CONFIG.serverAddress || '').trim();
  if (!HOST_RE.test(addr)) return { online: false, players: 0, max: 0 };
  return pingServer(addr);
});

ipcMain.handle('folder:open', () => {
  ensureUserDirs();
  return shell.openPath(GAME_DIR);
});

ipcMain.handle('link:open', (_e, which) => {
  const url = which === 'vk' ? CONFIG.vkUrl : CONFIG.websiteUrl;
  if (/^https:\/\//.test(url)) shell.openExternal(url);
});

ipcMain.handle('play', async () => {
  if (running) return { ok: false, error: 'Игра уже запущена' };
  const settings = loadSettings();
  if (!NICK_RE.test(settings.nickname)) return { ok: false, error: 'Сначала укажи ник' };
  const ramMb = clampRam(settings.ramMb);
  if (ramMb == null) return { ok: false, error: `Память: укажи число от 1024 МБ (макс. ${maxRamMb()} МБ)` };

  ensureUserDirs();
  const found = anticheat.scan(GAME_DIR);
  if (found.length) {
    await dialog.showMessageBox(win, {
      type: 'error', title: CONFIG.serverName, message: anticheat.MESSAGE,
      detail: found.map((f) => `${f.file} — ${f.reason}`).join('\n'), buttons: ['OK'], noLink: true,
    });
    return { ok: false, silent: true };
  }

  running = true;
  try {
    const effConfig = { ...CONFIG, minecraftVersion: settings.gameVersion || CONFIG.minecraftVersion };
    const catalog = await loadCatalog();
    const { warnings, child, logFile } = await core.launch({
      root: ROOT, gameDir: GAME_DIR, config: effConfig, settings, catalog, bundledDir, bundledGameDir,
      isEnabled: (m) => isEnabled(m, settings),
      onProgress: (p) => send('progress', p),
    });
    send('game:start', { warnings });
    win.minimize();
    child.on('exit', (code) => {
      running = false;
      if (win && !win.isDestroyed()) win.restore();
      send('game:exit', { code, logFile });
    });
    return { ok: true };
  } catch (e) {
    running = false;
    return { ok: false, error: e.message || String(e) };
  }
});

let pendingUpdate = null;
let updating = false;

ipcMain.handle('update:check', async () => {
  try {
    const r = await updater.check(CONFIG.updateUrl);
    pendingUpdate = r.available ? r : null;
    return { available: !!r.available, version: r.version || '' };
  } catch (e) {
    pendingUpdate = null;
    return { available: false, error: e.message };
  }
});

ipcMain.handle('update:install', async () => {
  if (running) return { ok: false, error: 'Закрой игру перед обновлением' };
  if (!pendingUpdate || updating) return { ok: false, error: 'Обновление недоступно' };
  updating = true;
  try {
    await updater.downloadAndInstall(pendingUpdate, (p) => send('update:progress', p));
    setTimeout(() => app.quit(), 300);
    return { ok: true };
  } catch (e) {
    updating = false;
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('cf:setKey', (_e, key) => {
  key = String(key || '').trim();
  if (!CF_KEY_RE.test(key)) return { ok: false, error: 'Недопустимые символы в ключе' };
  const s = loadSettings();
  s.curseforgeKey = key;
  saveSettings(s);
  return { ok: true };
});

ipcMain.handle('content:search', async (_e, a) => {
  try {
    a = a || {};
    if (!SOURCES.includes(a.source) || !TYPES.includes(a.type)) throw new Error('Неверные параметры поиска');
    const s = loadSettings();
    const r = await content.search({
      source: a.source, type: a.type,
      query: String(a.query || '').slice(0, 100),
      version: s.gameVersion || CONFIG.minecraftVersion,
      offset: Math.max(0, Math.min(5000, Math.floor(Number(a.offset)) || 0)),
      cfKey: s.curseforgeKey,
    });
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('content:install', async (_e, a) => {
  try {
    a = a || {};
    if (!SOURCES.includes(a.source) || !TYPES.includes(a.type) || !PROJECT_ID_RE.test(String(a.id || ''))) {
      throw new Error('Неверные параметры установки');
    }
    ensureUserDirs();
    const s = loadSettings();
    const r = await content.install({
      source: a.source, type: a.type, id: String(a.id),
      version: s.gameVersion || CONFIG.minecraftVersion,
      gameDir: GAME_DIR, cfKey: s.curseforgeKey,
    });
    const title = String(a.title || '').slice(0, 100);
    const fresh = loadSettings();
    for (const file of r.files) {
      fresh.installed = fresh.installed.filter((x) => !(x.file === file && x.type === a.type));
      fresh.installed.push({ file, type: a.type, enabled: true, title: title || file, source: a.source, id: String(a.id) });
    }
    saveSettings(fresh);
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

// ----- моды, установленные через каталог: включение, отключение, удаление -----
const INST_DIR = { mod: 'mods', resourcepack: 'resourcepacks' };
const instPath = (e) => path.join(GAME_DIR, INST_DIR[e.type], e.file + (e.enabled ? '' : '.disabled'));
const findInst = (s, file, type) => s.installed.find((x) => x.file === file && x.type === type);
const validInst = (file, type) =>
  typeof file === 'string' && /^[A-Za-z0-9._\-+() \[\]]+\.(jar|zip)$/.test(file) && TYPES.includes(type);

ipcMain.handle('installed:list', () => {
  const s = loadSettings();
  return s.installed.map(({ file, type, enabled, title, source }) => ({ file, type, enabled, title, source }));
});

ipcMain.handle('installed:toggle', (_e, file, type, on) => {
  if (running) return { ok: false, error: 'Закрой игру, чтобы менять моды' };
  if (!validInst(file, type)) return { ok: false, error: 'Неверный файл' };
  const s = loadSettings();
  const e = findInst(s, file, type);
  if (!e) return { ok: false, error: 'Файл не найден в списке' };
  const from = instPath(e);
  e.enabled = !!on;
  const to = instPath(e);
  try {
    if (from !== to && fs.existsSync(from)) fs.renameSync(from, to);
  } catch (err) {
    return { ok: false, error: 'Не удалось переименовать файл: ' + err.message };
  }
  saveSettings(s);
  return { ok: true };
});

ipcMain.handle('installed:remove', (_e, file, type) => {
  if (running) return { ok: false, error: 'Закрой игру, чтобы удалять моды' };
  if (!validInst(file, type)) return { ok: false, error: 'Неверный файл' };
  const s = loadSettings();
  const e = findInst(s, file, type);
  if (!e) return { ok: false, error: 'Файл не найден в списке' };
  try {
    fs.rmSync(instPath(e), { force: true });
  } catch (err) {
    return { ok: false, error: 'Не удалось удалить файл: ' + err.message };
  }
  s.installed = s.installed.filter((x) => x !== e);
  saveSettings(s);
  return { ok: true };
});

ipcMain.handle('ui:set', (_e, ui) => {
  ui = ui || {};
  if (!ACCENT_RE.test(String(ui.accent || ''))) return { ok: false, error: 'Неверный цвет' };
  const s = loadSettings();
  s.theme = ui.theme === 'light' ? 'light' : 'dark';
  s.accent = String(ui.accent).toLowerCase();
  saveSettings(s);
  return { ok: true };
});
