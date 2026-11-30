'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const AdmZip = require('adm-zip');

const MESSAGE = 'У вас установлены доп. модификации (только читы и X-Ray запрещены). Удалите их для входа';

const CHEAT = [
  /-wurst(-?client)?-/, /-meteor-?client-/, /-aristois-/, /-impact-?(client|v?\d)/, /-liquid-?bounce-/,
  /-future-?client-/, /-rusher-?hack-/, /-sal-?hack-/, /-konas-/, /-phobos-/, /-kami-?blue-/,
  /-thunder-?hack-/, /-bleach-?hack-/, /-huzuni-/, /-novoline-/, /-nodus-/, /-vape-?(v\d|lite|client)-/,
  /-inertia-?client-/, /-coffee-?client-/, /-pyro-?client-/, /-tenacity-?client-/, /-astolfo-/,
  /-(hack|hacked|cheat)-?client-/, /-kill-?aura-/, /-ghost-?client-/, /-fdp-?client-/,
  /-sigma-?client-/, /-rise-?client-/, /-lambda-?client-/, /-wolfram-?client-/, /-aoba-?client-/,
];
const XRAY = [/-x-?ray(-?(mod|ultimate|plus|client|lite))?-/, /-ore-?esp-/];
const PKGS = ['net/wurstclient/', 'meteordevelopment/meteorclient/', 'net/ccbluex/liquidbounce/', 'org/rusherhack/'];
const TEX = ['stone', 'dirt', 'netherrack', 'deepslate', 'cobblestone', 'gravel'];

const norm = (v) => `-${String(v).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-`;

function verdict(value, xrayOnly) {
  if (typeof value !== 'string' || !value) return null;
  const n = norm(value);
  if (XRAY.some((re) => re.test(n))) return 'X-Ray';
  if (!xrayOnly && (n === '-impact-' || CHEAT.some((re) => re.test(n)))) return 'чит-клиент';
  return null;
}

function transparentPng(buf) {
  try {
    if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return false;
    const w = buf.readUInt32BE(16);
    if (buf[24] !== 8 || buf[25] !== 6) return false;
    const parts = [];
    for (let o = 8; o + 8 <= buf.length;) {
      const len = buf.readUInt32BE(o);
      if (buf.toString('latin1', o + 4, o + 8) === 'IDAT') parts.push(buf.subarray(o + 8, o + 8 + len));
      o += len + 12;
    }
    const raw = zlib.inflateSync(Buffer.concat(parts));
    const stride = 1 + w * 4;
    for (let i = 0; i < raw.length; i++) if (i % stride !== 0 && raw[i] !== 0) return false;
    return raw.length > 0;
  } catch {
    return false;
  }
}

function walk(dir, depth) {
  let out = [];
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of list) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0) out = out.concat(walk(p, depth - 1)); }
    else out.push(p);
  }
  return out;
}

function inspectJar(file) {
  const byName = verdict(path.basename(file, path.extname(file)));
  if (byName) return byName;
  let zip;
  try { zip = new AdmZip(file); } catch { return null; }
  const text = (n) => {
    const e = zip.getEntry(n);
    return e ? e.getData().toString('utf8').replace(/^\uFEFF/, '') : '';
  };
  const names = [];
  const fj = text('fabric.mod.json');
  if (fj) {
    try { const j = JSON.parse(fj); names.push(j.id, j.name); }
    catch { for (const m of fj.matchAll(/"(?:id|name)"\s*:\s*"([^"]+)"/g)) names.push(m[1]); }
  }
  for (const f of ['META-INF/mods.toml', 'META-INF/neoforge.mods.toml']) {
    for (const m of text(f).matchAll(/^\s*(?:modId|displayName)\s*=\s*["']([^"']+)["']/gm)) names.push(m[1]);
  }
  for (const n of names) {
    const v = verdict(n);
    if (v) return v;
  }
  if (zip.getEntries().some((e) => PKGS.some((p) => e.entryName.startsWith(p)))) return 'чит-клиент';
  return null;
}

function inspectPack(p, isDir) {
  const byName = verdict(path.basename(p, path.extname(p)));
  if (byName) return byName;
  const rel = (t) => `assets/minecraft/textures/block/${t}.png`;
  let meta = '';
  let clear = 0;
  try {
    if (isDir) {
      const mf = path.join(p, 'pack.mcmeta');
      if (fs.existsSync(mf)) meta = fs.readFileSync(mf, 'utf8');
      for (const t of TEX) {
        const f = path.join(p, rel(t));
        if (fs.existsSync(f) && transparentPng(fs.readFileSync(f))) clear++;
      }
    } else {
      const z = new AdmZip(p);
      const m = z.getEntry('pack.mcmeta');
      if (m) meta = m.getData().toString('utf8');
      for (const t of TEX) {
        const e = z.getEntry(rel(t));
        if (e && transparentPng(e.getData())) clear++;
      }
    }
  } catch {
    return null;
  }
  if (clear >= 3) return 'X-Ray';
  const raw = meta.replace(/^\uFEFF/, '');
  let desc;
  try { const j = JSON.parse(raw); desc = JSON.stringify(j.pack ? j.pack.description : ''); } catch { desc = raw; }
  return verdict(desc, true);
}

function scan(gameDir) {
  const found = [];
  for (const f of walk(path.join(gameDir, 'mods'), 3)) {
    if (!/\.jar$/i.test(f)) continue;
    const r = inspectJar(f);
    if (r) found.push({ file: path.relative(gameDir, f), reason: r });
  }
  const packs = path.join(gameDir, 'resourcepacks');
  let list = [];
  try { list = fs.readdirSync(packs, { withFileTypes: true }); } catch { list = []; }
  for (const e of list) {
    if (!e.isDirectory() && !/\.zip$/i.test(e.name)) continue;
    const p = path.join(packs, e.name);
    const r = inspectPack(p, e.isDirectory());
    if (r) found.push({ file: path.relative(gameDir, p), reason: r });
  }
  return found;
}

module.exports = { scan, MESSAGE };
