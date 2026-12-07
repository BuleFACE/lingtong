#!/usr/bin/env node
/**
 * Minimal STUN Binding probe (RFC 5389) from a client host to the coturn
 * listener. Usage: node stun-probe.js [host] [port]
 * Default: 192.168.66.10:3478
 *
 * Sends one Binding Request, parses MAPPED-ADDRESS / XOR-MAPPED-ADDRESS,
 * prints the reflexive address and RTT. No external dependencies.
 */
const dgram = require('dgram');
const crypto = require('crypto');

const host = process.argv[2] || '192.168.66.10';
const port = parseInt(process.argv[3] || '3478', 10);

const COOKIE = 0x2112a442;

function buildBindingRequest() {
  const body = Buffer.alloc(20);
  body.writeUInt16BE(0x0001, 0); // Binding Request
  body.writeUInt16BE(0, 2);      // message length
  body.writeUInt32BE(COOKIE, 4);
  crypto.randomBytes(12).copy(body, 8); // transaction id
  return body;
}

function parseAddress(buf, offset, xor) {
  const family = buf[offset + 1];
  let p0 = buf.readUInt16BE(offset + 2);
  const ip0 = buf.readUInt32BE(offset + 4);
  if (xor) p0 ^= (COOKIE >>> 16);
  const port = p0 & 0xffff;
  let ip;
  if (family === 0x01) {
    const b = [
      (ip0 >>> 24) & 0xff, (ip0 >>> 16) & 0xff,
      (ip0 >>> 8) & 0xff, ip0 & 0xff,
    ];
    if (xor) {
      const c = [(COOKIE >>> 24) & 0xff, (COOKIE >>> 16) & 0xff,
                 (COOKIE >>> 8) & 0xff, COOKIE & 0xff];
      for (let i = 0; i < 4; i++) b[i] ^= c[i];
    }
    ip = b.join('.');
  } else {
    ip = 'ipv6-unsupported';
  }
  return { family, port, ip };
}

function parseResponse(msg) {
  const type = msg.readUInt16BE(0);
  const len = msg.readUInt16BE(2);
  const attrs = [];
  let off = 20;
  const end = 20 + len;
  while (off + 4 <= end) {
    const aType = msg.readUInt16BE(off);
    const aLen = msg.readUInt16BE(off + 2);
    const value = msg.slice(off + 4, off + 4 + aLen);
    attrs.push({ type: aType, value });
    off += 4 + aLen + (aLen % 2 ? 1 : 0);
  }
  let mapped = null;
  for (const a of attrs) {
    if (a.type === 0x0001) mapped = parseAddress(a.value, 0, false);
    if (a.type === 0x0020) mapped = parseAddress(a.value, 0, true);
  }
  return { type, len, mapped };
}

const sock = dgram.createSocket('udp4');
const start = Date.now();
let done = false;

const timer = setTimeout(() => {
  if (done) return;
  done = true;
  console.error('STUN probe: timeout waiting for response');
  sock.close();
  process.exit(1);
}, 5000);

sock.on('error', (err) => {
  if (done) return;
  done = true;
  clearTimeout(timer);
  console.error('STUN probe socket error:', err.message);
  sock.close();
  process.exit(1);
});

sock.on('message', (msg) => {
  if (done) return;
  done = true;
  clearTimeout(timer);
  const rtt = Date.now() - start;
  const res = parseResponse(msg);
  console.log(`STUN Binding response from ${host}:${port}`);
  console.log(`  message type    : 0x${res.type.toString(16).padStart(4, '0')}`);
  if (res.mapped) {
    console.log(`  reflexive addr  : ${res.mapped.ip}:${res.mapped.port}`);
  } else {
    console.log('  reflexive addr  : (no mapped address attribute)');
  }
  console.log(`  RTT             : ${rtt} ms`);
  sock.close();
  process.exit(0);
});

sock.send(buildBindingRequest(), port, host, (err) => {
  if (err) {
    done = true;
    clearTimeout(timer);
    console.error('STUN probe send error:', err.message);
    process.exit(1);
  }
  console.log(`STUN Binding request -> ${host}:${port}`);
});
