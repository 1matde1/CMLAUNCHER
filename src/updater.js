'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app } = require('electron');

const UA = 'LampovyLauncher/1.0';

const parseVer = (v) =>
  String(v || '').trim().replace(/^v/i, '').split(/[.+-]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);

function isNewer(a, b) {
  const x = parseVer(a);
  const y = parseVer(b);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

async function check(url) {
  if (!url) return { available: false };
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  let version, file, sha256;
  if (j.tag_name && Array.isArray(j.assets)) {
    version = j.tag_name;
    const a = j.assets.find((x) => /setup.*\.exe$/i.test(x.name)) || j.assets.find((x) => /\.exe$/i.test(x.name));
    if (a) {
      file = a.browser_download_url;
      if (typeof a.digest === 'string' && a.digest.startsWith('sha256:')) sha256 = a.digest.slice(7);
    }
  } else {
    version = j.version;
    file = j.url;
    sha256 = j.sha256;
  }
  if (!version || typeof file !== 'string' || !/^https:\/\//.test(file)) return { available: false };
  return {
    available: isNewer(version, app.getVersion()),
    version: String(version).replace(/^v/i, ''),
    url: file,
    sha256: sha256 ? String(sha256).toLowerCase() : '',
  };
}

async function downloadAndInstall(info, onProgress) {
  if (process.platform !== 'win32') throw new Error('Автообновление поддерживается только в Windows');
  const dir = path.join(os.tmpdir(), 'lampovy-update');
  fs.mkdirSync(dir, { recursive: true });
  const name = path.basename(decodeURIComponent(new URL(info.url).pathname)).replace(/[^\w.\-]/g, '_');
  const dest = path.join(dir, name);
  const part = dest + '.part';

  const r = await fetch(info.url, { headers: { 'User-Agent': UA } });
  if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
  const total = Number(r.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(part);
  const reader = r.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
    got += value.length;
    if (!out.write(value)) await new Promise((res) => out.once('drain', res));
    onProgress({ done: got, total });
  }
  await new Promise((res, rej) => { out.on('error', rej); out.end(res); });

  if (info.sha256 && hash.digest('hex') !== info.sha256) {
    fs.rmSync(part, { force: true });
    throw new Error('Не совпала контрольная сумма обновления');
  }
  fs.renameSync(part, dest);

  if (/setup|install/i.test(name)) {
    spawn(dest, ['/S', '--updated'], { detached: true, stdio: 'ignore' }).unref();
    return;
  }

  const cur = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  const bat = path.join(dir, 'update.bat');
  fs.writeFileSync(
    bat,
    [
      '@echo off',
      'set n=0',
      'ping 127.0.0.1 -n 3 >nul',
      ':r',
      'set /a n+=1',
      `move /Y "${dest}" "${cur}" >nul 2>&1 && goto ok`,
      'if %n% geq 30 exit',
      'ping 127.0.0.1 -n 2 >nul',
      'goto r',
      ':ok',
      `start "" "${cur}"`,
      'del "%~f0"',
    ].join('\r\n')
  );
  spawn('cmd.exe', ['/c', bat], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

module.exports = { check, downloadAndInstall };
