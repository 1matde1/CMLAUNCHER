// Server List Ping: узнаём, сколько игроков сейчас на сервере.
const net = require('net');

const HOST_RE = /^[A-Za-z0-9._-]+(:[0-9]{1,5})?$/;

const varInt = (n) => {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return Buffer.from(out);
};

const readVarInt = (buf, off) => {
  let num = 0, shift = 0, pos = off;
  for (;;) {
    if (pos >= buf.length) return null;
    const b = buf[pos++];
    num |= (b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7;
    if (shift > 35) throw new Error('bad varint');
  }
  return { value: num, next: pos };
};

const frame = (body) => Buffer.concat([varInt(body.length), body]);

function pingServer(address, timeout = 4000) {
  const m = HOST_RE.exec(String(address || ''));
  let host = '';
  let port = 25565;
  if (m) {
    const parts = m[0].split(':');
    host = parts[0];
    if (parts.length > 1) port = Math.min(65535, Math.max(1, parseInt(parts[1], 10) || 25565));
  }
  const online = host.length > 0 && port > 0 && port <= 65535;

  return new Promise((resolve) => {
    if (!online) return resolve({ online: false, players: 0, max: 0 });
    let buf = Buffer.alloc(0);
    const sock = net.connect({ host, port });
    const done = (r) => { sock.destroy(); resolve(r); };

    sock.setTimeout(timeout, () => done({ online: false }));
    sock.on('error', () => done({ online: false }));

    sock.on('connect', () => {
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port);
      const hello = Buffer.concat([
        varInt(0), varInt(767),
        varInt(Buffer.byteLength(host)), Buffer.from(host),
        portBuf, varInt(1),
      ]);
      sock.write(frame(hello));
      sock.write(frame(varInt(0)));
    });

    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      try {
        const len = readVarInt(buf, 0);
        if (!len || buf.length < len.next + len.value) return;
        const id = readVarInt(buf, len.next);
        const sl = readVarInt(buf, id.next);
        const json = JSON.parse(buf.slice(sl.next, sl.next + sl.value).toString('utf8'));
        done({ online: true, players: json.players?.online ?? 0, max: json.players?.max ?? 0 });
      } catch {
        /* ждём остаток пакета */
      }
    });
  });
}

module.exports = { pingServer };
