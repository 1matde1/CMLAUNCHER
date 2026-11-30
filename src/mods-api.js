'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UA = 'LampovyLauncher/1.0';
const MR = 'https://api.modrinth.com/v2';
const CF = 'https://api.curseforge.com/v1';
const CF_GAME = 432;
const CF_CLASS = { mod: 6, resourcepack: 12 };
const CF_FABRIC = 4;
const PAGE = 20;
const DIRS = { mod: 'mods', resourcepack: 'resourcepacks' };
const EXT = { mod: '.jar', resourcepack: '.zip' };
const enc = encodeURIComponent;

async function getJson(url, headers = {}) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function cfGet(p, key) {
  if (!key) throw new Error('Укажи API-ключ CurseForge в настройках');
  try {
    return await getJson(CF + p, { 'x-api-key': key });
  } catch (e) {
    if (/HTTP 40[13]/.test(e.message)) throw new Error('CurseForge: неверный API-ключ');
    throw new Error('CurseForge: ' + e.message);
  }
}

function safeName(name, type) {
  const n = path.basename(String(name || '')).replace(/[^\w.\-+() \[\]]/g, '_');
  if (!n.toLowerCase().endsWith(EXT[type])) throw new Error(`неожиданный тип файла: ${n}`);
  return n;
}

async function download(url, dest, hash) {
  if (!/^https:\/\//.test(String(url))) throw new Error('небезопасная ссылка на файл');
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (hash && crypto.createHash('sha1').update(buf).digest('hex') !== String(hash).toLowerCase()) {
    throw new Error('не совпала контрольная сумма');
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest + '.part', buf);
  fs.renameSync(dest + '.part', dest);
}

function hasFile(dir, slug) {
  const s = String(slug || '').toLowerCase();
  if (!s || !fs.existsSync(dir)) return false;
  return fs.readdirSync(dir).some((f) => f.toLowerCase().includes(s));
}

async function mrSearch({ type, query, version, offset }) {
  const facets = [[`project_type:${type}`]];
  if (type === 'mod') facets.push(['categories:fabric']);
  if (version) facets.push([`versions:${version}`]);
  const q =
    `query=${enc(query)}&facets=${enc(JSON.stringify(facets))}&limit=${PAGE}&offset=${offset}` +
    `&index=${query ? 'relevance' : 'downloads'}`;
  const j = await getJson(`${MR}/search?${q}`);
  return {
    total: j.total_hits,
    hits: j.hits.map((h) => ({
      id: h.project_id, source: 'modrinth', title: h.title, description: h.description,
      icon: h.icon_url || '', author: h.author || '', downloads: h.downloads || 0,
    })),
  };
}

async function mrInstall(id, ctx, depth) {
  if (ctx.seen.has(id)) return;
  ctx.seen.add(id);
  const q = [`game_versions=${enc(JSON.stringify([ctx.version]))}`];
  if (ctx.type === 'mod') q.push(`loaders=${enc('["fabric"]')}`);
  const list = await getJson(`${MR}/project/${id}/version?${q.join('&')}`);
  if (!list.length) throw new Error(`нет версии под Minecraft ${ctx.version}`);
  const v = list.find((x) => x.version_type === 'release') || list[0];
  const f = v.files.find((x) => x.primary) || v.files[0];
  const name = safeName(f.filename, ctx.type);
  await download(f.url, path.join(ctx.dir, name), f.hashes && f.hashes.sha1);
  ctx.files.push(name);
  if (ctx.type !== 'mod' || depth >= 3) return;
  for (const d of v.dependencies || []) {
    if (d.dependency_type !== 'required') continue;
    try {
      const pid = d.project_id || (await getJson(`${MR}/version/${d.version_id}`)).project_id;
      if (!pid || ctx.seen.has(pid)) continue;
      const p = await getJson(`${MR}/project/${pid}`);
      if (hasFile(ctx.dir, p.slug)) { ctx.seen.add(pid); continue; }
      await mrInstall(pid, ctx, depth + 1);
    } catch (e) {
      ctx.warnings.push(`Зависимость не установлена: ${e.message}`);
    }
  }
}

async function cfSearch({ type, query, version, offset, cfKey }) {
  const q = [
    `gameId=${CF_GAME}`, `classId=${CF_CLASS[type]}`, `pageSize=${PAGE}`, `index=${offset}`,
    'sortField=2', 'sortOrder=desc',
  ];
  if (query) q.push(`searchFilter=${enc(query)}`);
  if (version) q.push(`gameVersion=${enc(version)}`);
  if (type === 'mod') q.push(`modLoaderType=${CF_FABRIC}`);
  const j = await cfGet(`/mods/search?${q.join('&')}`, cfKey);
  return {
    total: j.pagination ? j.pagination.totalCount : j.data.length,
    hits: j.data.map((m) => ({
      id: String(m.id), source: 'curseforge', title: m.name, description: m.summary || '',
      icon: (m.logo && m.logo.thumbnailUrl) || '',
      author: (m.authors && m.authors[0] && m.authors[0].name) || '',
      downloads: Math.round(m.downloadCount || 0),
    })),
  };
}

async function cfInstall(id, ctx, depth) {
  if (ctx.seen.has(id)) return;
  ctx.seen.add(id);
  const q = `gameVersion=${enc(ctx.version)}&pageSize=20` + (ctx.type === 'mod' ? `&modLoaderType=${CF_FABRIC}` : '');
  const { data } = await cfGet(`/mods/${id}/files?${q}`, ctx.key);
  if (!data.length) throw new Error(`нет версии под Minecraft ${ctx.version}`);
  const f = data.find((x) => x.releaseType === 1) || data[0];
  if (!f.downloadUrl) throw new Error('автор запретил скачивание вне CurseForge');
  const name = safeName(f.fileName, ctx.type);
  const sha1 = (f.hashes || []).find((h) => h.algo === 1);
  await download(f.downloadUrl, path.join(ctx.dir, name), sha1 && sha1.value);
  ctx.files.push(name);
  if (ctx.type !== 'mod' || depth >= 3) return;
  for (const d of f.dependencies || []) {
    if (d.relationType !== 3) continue;
    try {
      const sid = String(d.modId);
      if (ctx.seen.has(sid)) continue;
      const { data: m } = await cfGet(`/mods/${sid}`, ctx.key);
      if (hasFile(ctx.dir, m.slug)) { ctx.seen.add(sid); continue; }
      await cfInstall(sid, ctx, depth + 1);
    } catch (e) {
      ctx.warnings.push(`Зависимость не установлена: ${e.message}`);
    }
  }
}

async function search({ source, type, query, version, offset, cfKey }) {
  const a = { type, query, version, offset, cfKey };
  return source === 'curseforge' ? cfSearch(a) : mrSearch(a);
}

async function install({ source, type, id, version, gameDir, cfKey }) {
  const dir = path.join(gameDir, DIRS[type]);
  fs.mkdirSync(dir, { recursive: true });
  const ctx = { dir, type, version, key: cfKey, seen: new Set(), files: [], warnings: [] };
  await (source === 'curseforge' ? cfInstall : mrInstall)(id, ctx, 0);
  return { files: ctx.files, warnings: ctx.warnings };
}

module.exports = { search, install };
