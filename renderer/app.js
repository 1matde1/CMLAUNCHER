'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const NICK_RE = /^[A-Za-z0-9_]{3,16}$/;
const JVM_RE = /^-[A-Za-z0-9_+\-=:.,]+$/;
const MEM_RE = /^-Xm[sx]/;
const VER_RE = /^[0-9A-Za-z._+-]{0,32}$/;
const JVM_EXAMPLES = ['-XX:+UseG1GC', '-XX:MaxGCPauseMillis=100'];
const DEFAULT_ACCENT = '#1bd96a';
const PRESETS = ['#1bd96a', '#4aa3ff', '#2dd4bf', '#f5a524', '#ef5b5b', '#a78bfa', '#ec6bb0'];
const TITLES = { home: 'Главная', instance: 'Моя сборка', browse: 'Каталог' };
let state;
let busy = false;
let ui = { theme: 'dark', accent: DEFAULT_ACCENT };
let browseStale = true;
let cType = 'mod';
let modFilter = 'all';
let installedList = [];

const fmtGb = (mb) => (mb / 1024).toFixed(1).replace(/\.0$/, '') + ' ГБ';

function toast(text, kind = 'error', ms = 6000) {
  const t = $('#toast');
  t.textContent = text;
  t.className = 'toast show ' + (kind === 'info' ? 'info' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = 'toast'), ms);
}

function plural(n) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'игрок';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'игрока';
  return 'игроков';
}

// ----- тема и акцент -----
function applyAccent(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const dark = (c) => Math.round(c * 0.88).toString(16).padStart(2, '0');
  const root = document.documentElement.style;
  root.setProperty('--accent', hex);
  root.setProperty('--accent-hover', '#' + dark(r) + dark(g) + dark(b));
  root.setProperty('--accent-fg', lum > 0.55 ? '#0b0d10' : '#ffffff');
  root.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, .14)`);
  $('#accentInput').value = hex;
  $$('.swatch').forEach((s) => s.classList.toggle('on', s.dataset.color === hex));
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $$('#themeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.theme === theme));
}

const saveUi = () => api.setUi({ theme: ui.theme, accent: ui.accent });

function initAppearance() {
  ui = {
    theme: state.settings.theme === 'light' ? 'light' : 'dark',
    accent: /^#[0-9a-f]{6}$/i.test(state.settings.accent) ? state.settings.accent.toLowerCase() : DEFAULT_ACCENT,
  };
  const box = $('#swatches');
  for (const c of PRESETS) {
    const s = document.createElement('button');
    s.className = 'swatch';
    s.dataset.color = c;
    s.style.background = c;
    s.setAttribute('aria-label', c);
    s.addEventListener('click', () => { ui.accent = c; applyAccent(c); saveUi(); });
    box.append(s);
  }
  applyTheme(ui.theme);
  applyAccent(ui.accent);
  $$('#themeSeg button').forEach((b) =>
    b.addEventListener('click', () => { ui.theme = b.dataset.theme; applyTheme(ui.theme); saveUi(); })
  );
  $('#accentInput').addEventListener('input', (e) => { ui.accent = e.target.value.toLowerCase(); applyAccent(ui.accent); });
  $('#accentInput').addEventListener('change', saveUi);
  $('#accentReset').addEventListener('click', () => { ui.accent = DEFAULT_ACCENT; applyAccent(ui.accent); saveUi(); });
}

// ----- навигация -----
function show(page) {
  $$('.page').forEach((p) => p.classList.toggle('on', p.id === 'page-' + page));
  $$('.rail-btn[data-page]').forEach((b) => b.classList.toggle('on', b.dataset.page === page));
  $('#pageTitle').textContent = TITLES[page];
  if (page === 'browse') openBrowse();
  if (page === 'instance') refreshInstalled();
}

// ----- главная -----
async function refreshPing() {
  const r = await api.ping();
  $('#onlineChip').classList.toggle('off', !r.online);
  $('#online').textContent = r.online ? r.players : '—';
  $('#onlineUnit').textContent = r.online ? plural(r.players) : 'сервер недоступен';
}

function renderNick() {
  const n = state.settings.nickname;
  $('#nickLine').textContent = n ? `Ник: ${n}` : 'Ник не указан';
  $('#nickLine').textContent = n ? 'Сменить ник' : 'Ник не указан';
  $('#navNick').textContent = n || 'Указать ник';
  $('#nickAvatar').textContent = n ? n.charAt(0).toUpperCase() : '?';
  $('#welcome').textContent = n ? `С возвращением, ${n}!` : 'Добро пожаловать!';
}

function catalogRow(m) {
  const li = document.createElement('li');
  const icon = el('span', m.name.charAt(0).toUpperCase(), 'avatar small neutral');
  const info = document.createElement('div');
  info.className = 'grow';
  info.append(el('strong', m.name), el('small', m.required ? `${m.description} · обязательный` : m.description));
  const sw = document.createElement('label');
  sw.className = 'sw';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = m.enabled;
  cb.disabled = m.required;
  cb.setAttribute('aria-label', m.name);
  cb.addEventListener('change', () => {
    m.enabled = cb.checked;
    api.toggleMod(m.id, cb.checked);
    if (modFilter === 'on') renderMods();
  });
  sw.append(cb, document.createElement('i'));
  li.append(icon, info, sw);
  return li;
}

function installedRow(x) {
  const title = x.title || x.file;
  const li = document.createElement('li');
  const icon = el('span', title.charAt(0).toUpperCase(), 'avatar small neutral');
  const info = document.createElement('div');
  info.className = 'grow';
  info.append(el('strong', title), el('small', `Из каталога · ${x.type === 'mod' ? 'мод' : 'ресурспак'} · ${x.file}`));
  const sw = document.createElement('label');
  sw.className = 'sw';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = x.enabled;
  cb.setAttribute('aria-label', title);
  cb.addEventListener('change', async () => {
    const r = await api.toggleInstalled(x.file, x.type, cb.checked);
    if (!r.ok) { cb.checked = !cb.checked; toast(r.error); return; }
    await refreshInstalled();
  });
  sw.append(cb, document.createElement('i'));
  const del = el('button', 'Удалить', 'btn small ghost-danger');
  del.addEventListener('click', async () => {
    const r = await api.removeInstalled(x.file, x.type);
    if (!r.ok) { toast(r.error); return; }
    await refreshInstalled();
  });
  li.append(icon, info, del, sw);
  return li;
}

function renderMods() {
  const ul = $('#modList');
  ul.textContent = '';
  const q = $('#modQuery').value.trim().toLowerCase();
  const match = (name, desc) => `${name} ${desc}`.toLowerCase().includes(q);
  const cat = state.mods.filter((m) =>
    (modFilter !== 'on' || m.enabled) && (modFilter !== 'optional' || !m.required) && match(m.name, m.description));
  const inst = installedList.filter((x) =>
    (modFilter !== 'on' || x.enabled) && match(x.title || x.file, x.file));
  const total = cat.length + inst.length;
  $('#modCount').textContent = `Моды · ${total}`;
  if (!total) {
    const li = document.createElement('li');
    li.textContent = 'Ничего не найдено';
    ul.append(li);
  }
  for (const m of cat) ul.append(catalogRow(m));
  for (const x of inst) ul.append(installedRow(x));
}

async function refreshInstalled() {
  installedList = await api.listInstalled();
  renderMods();
}

const setText = (sel, text) => $$(sel).forEach((e) => (e.textContent = text));
const setBar = (pct) => $$('.bar').forEach((e) => (e.style.width = pct + '%'));
function setState(text, on) {
  setText('.tagState', text);
  $$('.tagState').forEach((e) => e.classList.toggle('busy', on));
}

function setBusy(on, label) {
  busy = on;
  $$('.play').forEach((b) => (b.disabled = on));
  setState(on ? 'Подготовка' : 'Готов к запуску', on);
  setText('.playLabel', label || 'Играть');
  if (!on) setBar(0);
}

// ----- настройки: JVM -----
const parseJvm = () => $('#jvmArgs').value.split('\n').map((s) => s.trim()).filter(Boolean);

function jvmProblems(lines) {
  const mem = lines.filter((x) => MEM_RE.test(x));
  const bad = lines.filter((x) => !MEM_RE.test(x) && !JVM_RE.test(x));
  const out = [];
  if (mem.length) out.push(`Память задаётся ползунком, уберите: ${mem.join(', ')}`);
  if (bad.length) out.push(`Недопустимые флаги (не сохранятся): ${bad.join(', ')}`);
  return out.join('\n');
}

let jvmTimer;
async function saveJvm() {
  clearTimeout(jvmTimer);
  const lines = parseJvm();
  $('#jvmErr').textContent = jvmProblems(lines);
  const r = await api.setJvm(lines);
  state.settings.jvmArgs = r.jvmArgs;
}

async function init() {
  state = await api.getState();
  initAppearance();

  $('#title').textContent = state.server.name;
  $('#brandName').textContent = state.server.name;
  const letter = (state.server.name || 'C').trim().charAt(0).toUpperCase();
  $('#logo').textContent = letter;
  $('#avatar').textContent = letter;
  $('#desc').textContent = state.server.description;
  setText('.tagVer', state.server.version);
  $('#instName').textContent = state.server.name;
  $('#railAvatar').textContent = letter;
  $('#instAvatar').textContent = letter;
  $('.rail-btn.inst').title = state.server.name;
  $('#ver').textContent = 'v' + state.appVersion;
  document.title = state.server.name;
  renderNick();
  renderMods();
  refreshInstalled();

  const ram = $('#ram');
  ram.min = 1024;
  ram.max = state.maxRamMb;
  ram.value = Math.min(state.settings.ramMb || 4096, state.maxRamMb);
  $('#ramMax').textContent = fmtGb(state.maxRamMb);
  const showRam = () => ($('#ramVal').textContent = fmtGb(Number(ram.value)));
  showRam();
  ram.addEventListener('input', showRam);
  ram.addEventListener('change', () => api.setRam(Number(ram.value)));

  const baseBox = $('#baseJvm');
  baseBox.textContent = '';
  for (const a of state.baseJvmArgs || []) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = a;
    baseBox.append(chip);
  }
  const jvm = $('#jvmArgs');
  jvm.value = (state.settings.jvmArgs || []).join('\n');
  jvm.addEventListener('input', () => {
    $('#jvmErr').textContent = jvmProblems(parseJvm());
    clearTimeout(jvmTimer);
    jvmTimer = setTimeout(saveJvm, 500);
  });
  $('#jvmDefaults').addEventListener('click', () => { jvm.value = JVM_EXAMPLES.join('\n'); saveJvm(); });
  $('#jvmReset').addEventListener('click', () => { jvm.value = ''; saveJvm(); });

  const key = $('#cfKey');
  key.value = state.settings.curseforgeKey || '';
  key.addEventListener('change', async () => {
    const r = await api.setCfKey(key.value.trim());
    $('#cfErr').textContent = r.ok ? '' : r.error;
  });

  initBrowse();
  loadPopular();
  initUpdate();
  refreshPing();
  setInterval(refreshPing, 30000);
  if (!state.settings.nickname) openProfile();
}

// ----- профиль / ник -----
function openProfile() {
  $('#nickInput').value = state.settings.nickname;
  $('#nickErr').textContent = '';
  $('#dlgProfile').showModal();
  $('#nickInput').focus();
}
async function saveNick() {
  const v = $('#nickInput').value.trim();
  if (!NICK_RE.test(v)) {
    $('#nickErr').textContent = 'Ник: 3–16 символов, только латиница, цифры и _';
    return;
  }
  const r = await api.setNickname(v);
  if (!r.ok) { $('#nickErr').textContent = r.error; return; }
  state.settings.nickname = r.nickname;
  renderNick();
  $('#dlgProfile').close();
}

// ----- запуск -----
async function play() {
  if (busy) return;
  if (!state.settings.nickname) { openProfile(); return; }
  setBusy(true, 'Подготовка…');
  const r = await api.play();
  if (!r.ok) {
    setBusy(false);
    if (!r.silent) toast(r.error);
  }
}

api.on('progress', (p) => {
  const pct = p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
  setText('.playLabel', `${p.stage} ${pct}%`);
  setBar(pct);
});
api.on('game:start', ({ warnings }) => {
  setBusy(true, 'Игра запущена');
  setState('В игре', true);
  setBar(0);
  if (warnings && warnings.length) toast(warnings.join('\n'), 'info', 9000);
});
api.on('game:exit', ({ code, logFile }) => {
  setBusy(false);
  if (code) toast(`Игра закрылась с ошибкой (код ${code}). Подробности в логе:\n${logFile}`);
});

// ----- каталог -----
let cOffset = 0, cTotal = 0, cTimer = 0, cSeq = 0;

function cIcon(h) {
  if (h.icon) {
    const img = document.createElement('img');
    img.src = h.icon;
    img.alt = '';
    return img;
  }
  const ph = document.createElement('div');
  ph.className = 'ph';
  return ph;
}

const fmtCount = (n) => new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);

function el(tag, text, cls) {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function cItem(h, type) {
  const li = document.createElement('li');
  const info = document.createElement('div');
  info.className = 'grow';
  const head = el('div', '', 'head');
  head.append(el('strong', h.title));
  if (h.author) head.append(el('small', `от ${h.author}`));
  info.append(head, el('p', h.description));
  const side = el('div', '', 'side');
  const b = el('button', 'Установить', 'btn outline');
  b.addEventListener('click', async () => {
    b.disabled = true;
    b.textContent = 'Загрузка…';
    $('#cErr').textContent = '';
    const r = await api.installContent({ source: h.source, type, id: h.id, title: h.title });
    b.disabled = false;
    if (!r.ok) { b.textContent = 'Установить'; $('#cErr').textContent = r.error; toast(r.error); return; }
    b.textContent = 'Установлено';
    refreshInstalled();
    const msg = `Установлено: ${r.files.join(', ')}` + (r.warnings.length ? '\n' + r.warnings.join('\n') : '');
    $('#cInfo').textContent = msg;
    toast(msg, 'info');
  });
  side.append(b, el('small', `${fmtCount(h.downloads)} загрузок`));
  li.append(cIcon(h), info, side);
  return li;
}

async function loadPopular() {
  const box = $('#popular');
  box.textContent = '';
  for (let i = 0; i < 3; i++) box.append(el('div', '', 'tile skel'));
  const r = await api.searchContent({ source: 'modrinth', type: 'mod', query: '', offset: 0 });
  box.textContent = '';
  if (!r.ok || !r.hits.length) {
    box.append(el('p', r.ok ? 'Пока нет модов под эту версию' : 'Не удалось загрузить каталог', 'hint'));
    return;
  }
  for (const h of r.hits.slice(0, 3)) {
    const t = el('button', '', 'tile');
    const info = el('span', '', 'grow');
    info.append(el('strong', h.title), el('small', `${fmtCount(h.downloads)} загрузок`));
    t.append(cIcon(h), info, el('span', h.description, 'tile-desc'));
    t.addEventListener('click', () => {
      $('#cSource').value = 'modrinth';
      setType('mod');
      $('#cQuery').value = h.title;
      browseStale = true;
      show('browse');
    });
    box.append(t);
  }
}

async function cSearch(append) {
  const my = ++cSeq;
  if (!append) cOffset = 0;
  $('#cErr').textContent = '';
  const type = cType;
  if (!append) {
    $('#cList').textContent = '';
    for (let i = 0; i < 4; i++) $('#cList').append(el('li', '', 'skel-row skel'));
  }
  const r = await api.searchContent({
    source: $('#cSource').value, type, query: $('#cQuery').value.trim(), offset: cOffset,
  });
  if (my !== cSeq) return;
  if (!append) $('#cList').textContent = '';
  if (!r.ok) { $('#cErr').textContent = r.error; $('#cMore').hidden = true; return; }
  if (!r.hits.length && !append) $('#cErr').textContent = 'Ничего не найдено';
  for (const h of r.hits) $('#cList').append(cItem(h, type));
  cOffset += r.hits.length;
  cTotal = r.total;
  $('#cMore').hidden = !r.hits.length || cOffset >= cTotal;
}

function openBrowse() {
  $('#cVer').textContent = `Версия игры: ${state.server.version}. Файлы ставятся в папки mods и resourcepacks.`;
  if (browseStale) { browseStale = false; $('#cInfo').textContent = ''; cSearch(false); }
}

function setType(value) {
  cType = value;
  $$('#cType button').forEach((b) => b.classList.toggle('on', b.dataset.value === value));
}

function initBrowse() {
  $('#cMore').addEventListener('click', () => cSearch(true));
  $('#cSource').addEventListener('change', () => cSearch(false));
  $$('#cType button').forEach((b) => b.addEventListener('click', () => { setType(b.dataset.value); cSearch(false); }));
  $('#cQuery').addEventListener('input', () => { clearTimeout(cTimer); cTimer = setTimeout(() => cSearch(false), 400); });
  $('#cQuery').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { clearTimeout(cTimer); cSearch(false); }
  });
}

// ----- обновление -----
async function initUpdate() {
  const b = $('#btnUpdate');
  api.on('update:progress', (p) => {
    if (p.total) b.textContent = `Загрузка ${Math.round((p.done / p.total) * 100)}%`;
  });
  const u = await api.checkUpdate();
  if (!u.available) { $('#updHint').textContent = `Версия ${state.appVersion} — актуальная`; return; }
  const label = `Обновить до ${u.version}`;
  $('#updHint').textContent = 'Доступна новая версия лаунчера';
  b.disabled = false;
  b.classList.add('primary');
  b.textContent = label;
  b.addEventListener('click', async () => {
    b.disabled = true;
    b.textContent = 'Загрузка…';
    const r = await api.installUpdate();
    if (!r.ok) { b.disabled = false; b.textContent = label; toast(r.error); }
  });
}

// ----- кнопки -----
$$('.rail-btn[data-page]').forEach((b) => b.addEventListener('click', () => show(b.dataset.page)));
$$('[data-go]').forEach((b) => b.addEventListener('click', () => show(b.dataset.go)));
$$('.play').forEach((b) => b.addEventListener('click', play));
for (const id of ['#btnSettings', '#instSettings']) $(id).addEventListener('click', () => $('#dlgSettings').showModal());
$('#settingsClose').addEventListener('click', () => $('#dlgSettings').close());
$$('#settingsTabs button').forEach((b) => b.addEventListener('click', () => {
  $$('#settingsTabs button').forEach((x) => x.classList.toggle('on', x === b));
  $$('.pane').forEach((p) => p.classList.toggle('on', p.id === 'pane-' + b.dataset.pane));
}));
$('#modQuery').addEventListener('input', renderMods);
$$('#modFilter button').forEach((b) => b.addEventListener('click', () => {
  modFilter = b.dataset.filter;
  $$('#modFilter button').forEach((x) => x.classList.toggle('on', x === b));
  renderMods();
}));
$('#max').addEventListener('click', () => api.maximize());
$('#instFolder').addEventListener('click', () => api.openFolder());
$('#btnProfile').addEventListener('click', openProfile);
$('#nickChip').addEventListener('click', openProfile);
$('#nickSave').addEventListener('click', saveNick);
$('#nickCancel').addEventListener('click', () => $('#dlgProfile').close());
$('#nickInput').addEventListener('keydown', (e) => e.key === 'Enter' && saveNick());
$('#btnFolder').addEventListener('click', () => api.openFolder());
$('#openFolder').addEventListener('click', () => api.openFolder());
$('#vk').addEventListener('click', () => api.openLink('vk'));
$('#site').addEventListener('click', () => api.openLink('site'));
$('#min').addEventListener('click', () => api.minimize());
$('#close').addEventListener('click', () => api.close());

init();
