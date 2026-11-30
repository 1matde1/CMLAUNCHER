'use strict';
// Вся логика запуска: Java, Minecraft, Fabric, моды, аргументы, процесс игры.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const UA = 'LampovyLauncher/1.0';
const VERSION_MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const JAVA_RUNTIMES =
  'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';
const FABRIC_META = 'https://meta.fabricmc.net/v2/versions/loader';
const ASSETS_URL = 'https://resources.download.minecraft.net';

const OS = { win32: 'windows', darwin: 'osx', linux: 'linux' }[process.platform];
const ARCH = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? 'x86' : 'x86_64';

// ---------- утилиты ----------
async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${url}`);
  return r.json();
}

const sha1File = (p) =>
  new Promise((res, rej) => {
    const h = crypto.createHash('sha1');
    fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });

async function ensureFile(url, dest, { sha1, size, checkHash } = {}) {
  if (fs.existsSync(dest)) {
    if (checkHash && sha1) {
      if ((await sha1File(dest)) === sha1) return false;
    } else if (size == null || fs.statSync(dest).size === size) {
      return false;
    }
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let lastErr;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (sha1 && crypto.createHash('sha1').update(buf).digest('hex') !== sha1) {
        throw new Error('не совпала контрольная сумма');
      }
      fs.writeFileSync(dest + '.part', buf);
      fs.renameSync(dest + '.part', dest);
      return true;
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`Не скачалось ${url}: ${lastErr.message}`);
}

async function pool(items, limit, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    })
  );
}

function ruleOk(rules) {
  if (!rules || !rules.length) return true;
  let ok = false;
  for (const r of rules) {
    if (r.features) continue; // демо, свой размер окна и т.п. — не используем
    if (r.os) {
      if (r.os.name && r.os.name !== OS) continue;
      if (r.os.arch && r.os.arch !== ARCH) continue;
    }
    ok = r.action === 'allow';
  }
  return ok;
}

function mavenPath(name) {
  const [g, a, v, c] = name.split(':');
  return `${g.replace(/\./g, '/')}/${a}/${v}/${a}-${v}${c ? '-' + c : ''}.jar`;
}
const libKey = (name) => name.split(':').filter((_, i) => i !== 2).join(':');

function offlineUuid(name) {
  const h = crypto.createHash('md5').update('OfflinePlayer:' + name).digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

// ---------- версия: Minecraft + Fabric ----------
async function cachedJson(url, file) {
  try {
    const j = await getJson(url);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(j));
    return j;
  } catch (e) {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); // оффлайн
    throw e;
  }
}

async function loadVersion(root, config) {
  const mc = config.minecraftVersion;
  const vdir = path.join(root, 'versions', mc);

  const manifest = await cachedJson(VERSION_MANIFEST, path.join(root, 'version_manifest.json'));
  const entry = manifest.versions.find((v) => v.id === mc);
  const base = entry
    ? await cachedJson(entry.url, path.join(vdir, mc + '.json'))
    : JSON.parse(fs.readFileSync(path.join(vdir, mc + '.json'), 'utf8'));

  let loaderVer = config.fabricLoaderVersion;
  if (!loaderVer) {
    const list = await cachedJson(`${FABRIC_META}/${mc}`, path.join(root, 'fabric', `loaders-${mc}.json`));
    const stable = list.find((l) => l.loader.stable) || list[0];
    if (!stable) throw new Error(`Fabric пока не поддерживает Minecraft ${mc}`);
    loaderVer = stable.loader.version;
  }
  const fabric = await cachedJson(
    `${FABRIC_META}/${mc}/${loaderVer}/profile/json`,
    path.join(root, 'fabric', `profile-${mc}-${loaderVer}.json`)
  );

  // Склеиваем ванильный профиль и профиль Fabric
  const seen = new Set();
  const libraries = [];
  for (const lib of [...fabric.libraries, ...base.libraries]) {
    const key = libKey(lib.name);
    if (seen.has(key)) continue;
    seen.add(key);
    libraries.push(lib);
  }
  return {
    id: mc,
    libraries,
    mainClass: fabric.mainClass,
    jvm: [...(base.arguments?.jvm || []), ...(fabric.arguments?.jvm || [])],
    game: base.arguments
      ? [...(base.arguments.game || []), ...(fabric.arguments?.game || [])]
      : (base.minecraftArguments || '').split(' '),
    assetIndex: base.assetIndex,
    clientJar: base.downloads.client,
    javaComponent: base.javaVersion?.component || 'java-runtime-epsilon',
  };
}

async function downloadGame(root, ver, onProgress) {
  const libs = [];
  for (const lib of ver.libraries) {
    if (!ruleOk(lib.rules)) continue;
    if (lib.downloads?.artifact) {
      const a = lib.downloads.artifact;
      libs.push({ url: a.url, dest: path.join(root, 'libraries', a.path), sha1: a.sha1, size: a.size });
    } else if (lib.url) {
      const rel = mavenPath(lib.name);
      libs.push({ url: lib.url.replace(/\/?$/, '/') + rel, dest: path.join(root, 'libraries', rel), sha1: lib.sha1 });
    }
  }
  const clientJar = path.join(root, 'versions', ver.id, ver.id + '.jar');
  libs.push({ url: ver.clientJar.url, dest: clientJar, sha1: ver.clientJar.sha1, size: ver.clientJar.size });

  let done = 0;
  const step = (stage, total) => onProgress({ stage, done: ++done, total });

  done = 0;
  await pool(libs, 8, async (f) => {
    await ensureFile(f.url, f.dest, f);
    step('Загрузка библиотек', libs.length);
  });

  const indexFile = path.join(root, 'assets', 'indexes', ver.assetIndex.id + '.json');
  await ensureFile(ver.assetIndex.url, indexFile, { sha1: ver.assetIndex.sha1, size: ver.assetIndex.size });
  const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  const objects = Object.values(index.objects);

  done = 0;
  await pool(objects, 16, async (o) => {
    const p = o.hash.slice(0, 2) + '/' + o.hash;
    await ensureFile(`${ASSETS_URL}/${p}`, path.join(root, 'assets', 'objects', p), { size: o.size });
    step('Загрузка ресурсов игры', objects.length);
  });

  return { libPaths: libs.map((l) => l.dest), clientJar };
}

// ---------- Java ----------
function runtimeKey() {
  const a = process.arch;
  if (process.platform === 'win32') return a === 'arm64' ? 'windows-arm64' : 'windows-x64';
  if (process.platform === 'darwin') return a === 'arm64' ? 'mac-os-arm64' : 'mac-os';
  return 'linux';
}
function javaBin(dir) {
  if (process.platform === 'win32') return path.join(dir, 'bin', 'java.exe');
  if (process.platform === 'darwin') return path.join(dir, 'jre.bundle', 'Contents', 'Home', 'bin', 'java');
  return path.join(dir, 'bin', 'java');
}

async function ensureJava(root, component, onProgress) {
  const dir = path.join(root, 'runtime', component);
  const marker = path.join(dir, '.installed');
  let entry;
  try {
    const all = await getJson(JAVA_RUNTIMES);
    entry = all[runtimeKey()]?.[component]?.[0];
  } catch (e) {
    if (fs.existsSync(marker)) return javaBin(dir); // оффлайн, Java уже стоит
    throw e;
  }
  if (!entry) throw new Error(`Для твоей системы нет Java-рантайма ${component}`);

  const stamp = entry.manifest.sha1;
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === stamp) return javaBin(dir);

  const manifest = await getJson(entry.manifest.url);
  const files = Object.entries(manifest.files);
  let done = 0;
  await pool(files, 8, async ([rel, f]) => {
    const dest = path.join(dir, rel);
    if (f.type === 'directory') {
      fs.mkdirSync(dest, { recursive: true });
    } else if (f.type === 'file') {
      const raw = f.downloads.raw;
      await ensureFile(raw.url, dest, { sha1: raw.sha1, size: raw.size });
      if (f.executable && process.platform !== 'win32') fs.chmodSync(dest, 0o755);
    } else if (f.type === 'link' && process.platform !== 'win32') {
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        if (!fs.existsSync(dest)) fs.symlinkSync(f.target, dest);
      } catch { /* не критично */ }
    }
    onProgress({ stage: 'Установка Java', done: ++done, total: files.length });
  });
  fs.writeFileSync(marker, stamp);
  return javaBin(dir);
}

// ---------- моды ----------
async function modrinthFile(slug, mcVersion) {
  const q = `loaders=${encodeURIComponent('["fabric"]')}&game_versions=${encodeURIComponent(`["${mcVersion}"]`)}`;
  const versions = await getJson(`https://api.modrinth.com/v2/project/${slug}/version?${q}`);
  if (!versions.length) throw new Error(`нет версии под Minecraft ${mcVersion}`);
  const file = versions[0].files.find((f) => f.primary) || versions[0].files[0];
  return { url: file.url, sha1: file.hashes.sha1 };
}

async function fetchMod(mod, cached, { bundledDir, mcVersion }) {
  const s = mod.source || {};
  if (s.bundled) {
    const src = path.join(bundledDir, s.bundled);
    if (!fs.existsSync(src)) throw new Error(`положи файл ${s.bundled} в папку bundled-mods`);
    fs.copyFileSync(src, cached);
  } else if (s.modrinth) {
    try {
      const f = await modrinthFile(s.modrinth, mcVersion);
      await ensureFile(f.url, cached, { sha1: f.sha1, checkHash: true });
    } catch (e) {
      if (!fs.existsSync(cached)) throw e; // нет сети — используем то, что скачано раньше
    }
  } else if (s.url) {
    await ensureFile(s.url, cached, { sha1: s.sha1, checkHash: true });
  } else {
    throw new Error('у мода не указан source');
  }
}

async function syncMods({ root, gameDir, config, catalog, bundledDir, isEnabled, onProgress }) {
  const cacheDir = path.join(root, 'modcache');
  const modsDir = path.join(gameDir, 'mods');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(modsDir, { recursive: true });
  const warnings = [];
  let n = 0;

  for (const mod of catalog.mods) {
    onProgress({ stage: 'Проверка модов', done: n++, total: catalog.mods.length });
    const target = path.join(modsDir, mod.id + '.jar');
    if (!isEnabled(mod)) {
      if (fs.existsSync(target)) fs.rmSync(target);
      continue;
    }
    const cached = path.join(cacheDir, mod.id + '.jar');
    try {
      await fetchMod(mod, cached, { bundledDir, mcVersion: config.minecraftVersion });
      if (!fs.existsSync(target) || (await sha1File(target)) !== (await sha1File(cached))) {
        fs.copyFileSync(cached, target);
      }
    } catch (e) {
      if (mod.required) throw new Error(`Не удалось подготовить мод «${mod.name}»: ${e.message}`);
      if (fs.existsSync(target)) fs.rmSync(target);
      warnings.push(`Мод «${mod.name}» пропущен: ${e.message}`);
    }
  }
  onProgress({ stage: 'Проверка модов', done: n, total: catalog.mods.length });
  return warnings;
}

// ---------- файлы игры (эмоции и т.п.) ----------
// Копирует bundled-game/ в папку игры: файл берётся, если его нет или он отличается.
async function syncGameFiles(srcRoot, gameDir) {
  if (!srcRoot || !fs.existsSync(srcRoot)) return;
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.'))
      .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const src of walk(srcRoot)) {
    const dest = path.join(gameDir, path.relative(srcRoot, src));
    if (fs.existsSync(dest) && (await sha1File(dest)) === (await sha1File(src))) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

// ---------- запуск ----------
function expandArgs(list, vars) {
  const sub = (s) => s.replace(/\$\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : ''));
  const out = [];
  for (const a of list) {
    if (typeof a === 'string') out.push(sub(a));
    else if (ruleOk(a.rules)) (Array.isArray(a.value) ? a.value : [a.value]).forEach((v) => out.push(sub(v)));
  }
  return out;
}

async function launch({ root, gameDir, config, settings, catalog, bundledDir, bundledGameDir, isEnabled, onProgress }) {
  fs.mkdirSync(gameDir, { recursive: true });

  onProgress({ stage: 'Подготовка', done: 0, total: 1 });
  const ver = await loadVersion(root, config);
  const { libPaths, clientJar } = await downloadGame(root, ver, onProgress);
  const java = await ensureJava(root, ver.javaComponent, onProgress);
  const warnings = await syncMods({ root, gameDir, config, catalog, bundledDir, isEnabled, onProgress });

  await syncGameFiles(bundledGameDir, gameDir);

  const nativesDir = path.join(root, 'versions', ver.id, 'natives');
  fs.mkdirSync(nativesDir, { recursive: true });

  const vars = {
    auth_player_name: settings.nickname,
    auth_uuid: offlineUuid(settings.nickname),
    auth_access_token: '0',
    auth_xuid: '0',
    clientid: '0',
    user_type: 'legacy',
    version_name: ver.id,
    version_type: 'release',
    game_directory: gameDir,
    assets_root: path.join(root, 'assets'),
    assets_index_name: ver.assetIndex.id,
    natives_directory: nativesDir,
    launcher_name: 'LampovyLauncher',
    launcher_version: '1.0',
    classpath: [...libPaths.filter((p) => p !== clientJar), clientJar].join(path.delimiter),
    classpath_separator: path.delimiter,
    library_directory: path.join(root, 'libraries'),
  };

  const baseJvm = Array.isArray(config.baseJvmArgs) ? config.baseJvmArgs : [];
const userJvm = Array.isArray(settings.jvmArgs)
    ? [...new Set(settings.jvmArgs.map((x) => String(x).trim()).filter(Boolean))]
    : [];

  const args = [
    `-Xmx${settings.ramMb}M`,
    '-Xms512M',
    ...baseJvm,
    ...userJvm,
    `-Dlampovy.server=${config.serverAddress}`,
    ...expandArgs(ver.jvm, vars),
    ver.mainClass,
    ...expandArgs(ver.game, vars).filter((a) => a !== ''),
  ];

  onProgress({ stage: 'Запуск игры', done: 1, total: 1 });
  const logFile = path.join(root, 'last-run.log');
  const log = fs.createWriteStream(logFile);
  const child = spawn(java, args, { cwd: gameDir, windowsHide: true });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.on('exit', () => log.end());
  child.on('error', (e) => log.write('\nspawn error: ' + e.message));
  return { child, warnings, logFile };
}

module.exports = { launch };
