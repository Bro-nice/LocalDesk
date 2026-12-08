import 'dotenv/config';
import { execFile, spawn, ChildProcess } from 'child_process';
import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const isProd = process.env.NODE_ENV === 'production';

interface PeerMetadata {
  peerId: string;
  role: 'desktop' | 'mobile';
  deviceName: string;
  platform: 'android' | 'ios' | 'macos' | 'windows' | 'linux' | 'web';
  batteryLevel?: number;
  isCharging?: boolean;
  publicKeyJwk?: JsonWebKey;
  passwordHash?: string;
}

interface ConnectedClient {
  ws: WebSocket;
  roomCode: string;
  meta: PeerMetadata;
  joinedAt: number;
}

interface AdbDeviceInfo {
  serial: string;
  state: string;
  model?: string;
  width?: number;
  height?: number;
}

interface AdbFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

const rooms = new Map<string, Map<string, ConnectedClient>>();

const HOST_PORT_RE = /^[a-zA-Z0-9.\-:]{3,64}$/;
const PAIR_CODE_RE = /^\d{4,8}$/;
const SERIAL_RE = /^[a-zA-Z0-9._:\-]{2,64}$/;
const ADB_PATH_RE = /^\/(?:sdcard|storage\/emulated\/0)(?:\/[a-zA-Z0-9._ \-()]+)*\/?$/;
const ALLOWED_KEYCODES = new Set([
  'KEYCODE_HOME',
  'KEYCODE_BACK',
  'KEYCODE_APP_SWITCH',
  'KEYCODE_VOLUME_UP',
  'KEYCODE_VOLUME_DOWN',
  'KEYCODE_POWER',
  'KEYCODE_DEL',
  'KEYCODE_ENTER',
  'KEYCODE_SPACE',
  'KEYCODE_TAB',
  'KEYCODE_ESCAPE',
  'KEYCODE_DPAD_UP',
  'KEYCODE_DPAD_DOWN',
  'KEYCODE_DPAD_LEFT',
  'KEYCODE_DPAD_RIGHT',
]);

async function checkBinary(cmd: string, args: string[]): Promise<boolean> {
  try {
    await execFileAsync(cmd, args, { timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

async function listAdbDevices(): Promise<AdbDeviceInfo[]> {
  try {
    const { stdout } = await execFileAsync('adb', ['devices', '-l'], { timeout: 3000 });
    const lines = stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('List of devices'));

    const devices: AdbDeviceInfo[] = [];
    for (const line of lines) {
      const parts = line.split(/\s+/);
      const serial = parts[0];
      const state = parts[1] || 'unknown';
      if (!serial || !SERIAL_RE.test(serial)) continue;
      const modelMatch = line.match(/model:([^\s]+)/);
      let width = 1080;
      let height = 2400;
      if (state === 'device') {
        try {
          const sizeRes = await execFileAsync('adb', ['-s', serial, 'shell', 'wm', 'size'], {
            timeout: 2000,
          });
          const m = sizeRes.stdout.match(/(\d+)x(\d+)/);
          if (m) {
            width = parseInt(m[1], 10);
            height = parseInt(m[2], 10);
          }
        } catch {
          // Keep default dimensions
        }
      }
      devices.push({
        serial,
        state,
        model: modelMatch ? modelMatch[1].replace(/_/g, ' ') : serial,
        width,
        height,
      });
    }
    return devices;
  } catch {
    return [];
  }
}

function parseAdbLsOutput(stdout: string, basePath: string): AdbFileEntry[] {
  const cleanBase = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath;
  const entries: AdbFileEntry[] = [];
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('total ')) continue;
    // Match standard toybox ls -la: drwxrwx--x 4 root sdcard_rw 4096 2026-12-07 10:00 Download
    const match = line.match(
      /^([dl\-])[rwxstST\-]{9}\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(.+)$/
    );
    if (!match) continue;
    const kind = match[1];
    const size = parseInt(match[2], 10) || 0;
    let name = match[3].trim();
    if (kind === 'l' && name.includes(' -> ')) {
      name = name.split(' -> ')[0].trim();
    }
    if (name === '.' || name === '..') continue;
    entries.push({
      name,
      path: `${cleanBase}/${name}`,
      isDir: kind === 'd',
      size,
    });
  }
  return entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
}

function escapeAdbText(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/ /g, '%s')
    .replace(/(["'<>|;&$`()])/g, '\\$1');
}

function getQualityPreset(quality: unknown): { size: string; bitrate: string; fps: string } {
  if (quality === 'high') return { size: '1080x2400', bitrate: '6000000', fps: '30' };
  if (quality === 'fast') return { size: '540x1200', bitrate: '1500000', fps: '24' };
  return { size: '720x1600', bitrate: '3500000', fps: '30' };
}

// Standalone, zero-dependency local agent for Windows, macOS, and Linux (Node 18+)
const LOCAL_BRIDGE_SCRIPT = `#!/usr/bin/env node
// LocalDesk Real-Time Android Local Bridge (Zero external dependencies - Node 18+)
// Run on Windows, macOS, or Linux:
//   node airdesk-local-bridge.mjs
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);
const PORT = 3845;
const HOST_PORT_RE = /^[a-zA-Z0-9.\\-:]{3,64}$/;
const PAIR_CODE_RE = /^\\d{4,8}$/;
const SERIAL_RE = /^[a-zA-Z0-9._:\\-]{2,64}$/;
const ADB_PATH_RE = /^\\/(?:sdcard|storage\\/emulated\\/0)(?:\\/[a-zA-Z0-9._ \\-()]+)*\\/?$/;
const ALLOWED_KEYCODES = new Set([
  'KEYCODE_HOME', 'KEYCODE_BACK', 'KEYCODE_APP_SWITCH',
  'KEYCODE_VOLUME_UP', 'KEYCODE_VOLUME_DOWN', 'KEYCODE_POWER',
  'KEYCODE_DEL', 'KEYCODE_ENTER', 'KEYCODE_SPACE', 'KEYCODE_TAB',
  'KEYCODE_ESCAPE', 'KEYCODE_DPAD_UP', 'KEYCODE_DPAD_DOWN',
  'KEYCODE_DPAD_LEFT', 'KEYCODE_DPAD_RIGHT',
]);

async function hasBin(cmd, args) {
  try { await execFileAsync(cmd, args, { timeout: 2000 }); return true; } catch { return false; }
}

async function listDevices() {
  try {
    const { stdout } = await execFileAsync('adb', ['devices', '-l'], { timeout: 3000 });
    const lines = stdout.split('\\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('List of devices'));
    const out = [];
    for (const line of lines) {
      const [serial, state] = line.split(/\\s+/);
      if (!serial || !SERIAL_RE.test(serial)) continue;
      const modelMatch = line.match(/model:([^\\s]+)/);
      let width = 1080, height = 2400;
      if (state === 'device') {
        try {
          const s = await execFileAsync('adb', ['-s', serial, 'shell', 'wm', 'size'], { timeout: 2000 });
          const m = s.stdout.match(/(\\d+)x(\\d+)/);
          if (m) { width = +m[1]; height = +m[2]; }
        } catch {}
      }
      out.push({ serial, state, model: modelMatch ? modelMatch[1].replace(/_/g, ' ') : serial, width, height });
    }
    return out;
  } catch { return []; }
}

function parseLs(stdout, basePath) {
  const cleanBase = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath;
  const entries = [];
  for (const rawLine of stdout.split('\\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('total ')) continue;
    const match = line.match(/^([dl\\-])[rwxstST\\-]{9}\\s+\\d+\\s+\\S+\\s+\\S+\\s+(\\d+)\\s+\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}\\s+(.+)$/);
    if (!match) continue;
    const kind = match[1];
    const size = parseInt(match[2], 10) || 0;
    let name = match[3].trim();
    if (kind === 'l' && name.includes(' -> ')) name = name.split(' -> ')[0].trim();
    if (name === '.' || name === '..') continue;
    entries.push({ name, path: cleanBase + '/' + name, isDir: kind === 'd', size });
  }
  return entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
}

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len <= 65535) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len >>> 0, 6);
  }
  return Buffer.concat([header, payloadBuf]);
}

function attachWsDecoder(socket, onText, onClose) {
  let buf = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = buf.readUInt32BE(6);
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) return;
      const mask = masked ? buf.subarray(offset, offset + 4) : null;
      const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
      if (mask) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      }
      buf = buf.subarray(offset + maskLen + len);
      if (opcode === 0x8) { socket.end(); return; }
      if (opcode === 0x9) { socket.write(encodeWsFrame(0xA, payload)); continue; }
      if (opcode === 0x1) onText(payload.toString('utf8'));
    }
  });
  socket.on('close', onClose);
  socket.on('error', onClose);
}

const server = createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-File-Name,X-Adb-Serial,X-Adb-Dest');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
  const readBody = () => new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });

  if (urlObj.pathname === '/status' && req.method === 'GET') {
    const adbOk = await hasBin('adb', ['version']);
    const ffmpegOk = await hasBin('ffmpeg', ['-version']);
    const devices = adbOk ? await listDevices() : [];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ available: adbOk, highFps: ffmpegOk, devices }));
    return;
  }

  if (urlObj.pathname === '/pair' && req.method === 'POST') {
    const { address, code } = JSON.parse((await readBody()).toString() || '{}');
    if (!HOST_PORT_RE.test(address || '') || !PAIR_CODE_RE.test(code || '')) {
      res.writeHead(400); res.end(JSON.stringify({ ok: false, error: 'Invalid IP:port or pairing code' })); return;
    }
    try {
      const { stdout } = await execFileAsync('adb', ['pair', address, code], { timeout: 10000 });
      res.writeHead(200); res.end(JSON.stringify({ ok: true, output: stdout.trim() }));
    } catch (e) { res.writeHead(400); res.end(JSON.stringify({ ok: false, error: e.message })); }
    return;
  }

  if (urlObj.pathname === '/connect' && req.method === 'POST') {
    const { address } = JSON.parse((await readBody()).toString() || '{}');
    if (!HOST_PORT_RE.test(address || '')) {
      res.writeHead(400); res.end(JSON.stringify({ ok: false, error: 'Invalid IP:port' })); return;
    }
    try {
      const { stdout } = await execFileAsync('adb', ['connect', address], { timeout: 8000 });
      const devices = await listDevices();
      res.writeHead(200); res.end(JSON.stringify({ ok: true, output: stdout.trim(), devices }));
    } catch (e) { res.writeHead(400); res.end(JSON.stringify({ ok: false, error: e.message })); }
    return;
  }

  if (urlObj.pathname === '/ls' && req.method === 'GET') {
    const serial = urlObj.searchParams.get('serial') || '';
    const targetPath = urlObj.searchParams.get('path') || '/sdcard/Download';
    if (!SERIAL_RE.test(serial) || !ADB_PATH_RE.test(targetPath)) {
      res.writeHead(400); res.end(JSON.stringify({ ok: false, error: 'Invalid serial or path' })); return;
    }
    try {
      const { stdout } = await execFileAsync('adb', ['-s', serial, 'shell', 'ls', '-la', targetPath], { timeout: 5000 });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: targetPath, entries: parseLs(stdout, targetPath) }));
    } catch (e) { res.writeHead(500); res.end(JSON.stringify({ ok: false, error: e.message })); }
    return;
  }

  if (urlObj.pathname === '/pull' && req.method === 'GET') {
    const serial = urlObj.searchParams.get('serial') || '';
    const targetPath = urlObj.searchParams.get('path') || '';
    if (!SERIAL_RE.test(serial) || !ADB_PATH_RE.test(targetPath)) {
      res.writeHead(400); res.end('Invalid serial or path'); return;
    }
    const baseName = path.basename(targetPath);
    const tmpPath = path.join(os.tmpdir(), 'airdesk_pull_' + Date.now() + '_' + baseName.replace(/[^a-zA-Z0-9._-]/g, '_'));
    try {
      await execFileAsync('adb', ['-s', serial, 'pull', targetPath, tmpPath], { timeout: 30000 });
      const data = fs.readFileSync(tmpPath);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="' + baseName + '"',
      });
      res.end(data);
    } catch (e) {
      res.writeHead(500); res.end(e.message);
    } finally {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
    return;
  }

  if (urlObj.pathname === '/push' && req.method === 'POST') {
    const serial = String(req.headers['x-adb-serial'] || '');
    const rawName = String(req.headers['x-file-name'] || 'upload.bin');
    const destDir = String(req.headers['x-adb-dest'] || '/sdcard/Download');
    const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!SERIAL_RE.test(serial) || !ADB_PATH_RE.test(destDir)) {
      res.writeHead(400); res.end(JSON.stringify({ ok: false, error: 'Invalid device serial or destination' })); return;
    }
    const cleanDest = destDir.endsWith('/') ? destDir.slice(0, -1) : destDir;
    const body = await readBody();
    const tmpPath = path.join(os.tmpdir(), 'airdesk_' + Date.now() + '_' + safeName);
    try {
      fs.writeFileSync(tmpPath, body);
      await execFileAsync('adb', ['-s', serial, 'push', tmpPath, cleanDest + '/' + safeName], { timeout: 30000 });
      res.writeHead(200); res.end(JSON.stringify({ ok: true, path: cleanDest + '/' + safeName }));
    } catch (e) {
      res.writeHead(500); res.end(JSON.stringify({ ok: false, error: e.message }));
    } finally {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
    return;
  }

  if (urlObj.pathname === '/open-settings' && req.method === 'POST') {
    const body = JSON.parse((await readBody()).toString('utf8') || '{}');
    const serial = String(body.serial || '');
    const target = String(body.target || 'cast');
    const ACTION_MAP = {
      cast: 'android.settings.CAST_SETTINGS',
      display: 'android.settings.DISPLAY_SETTINGS',
      dev_options: 'android.settings.APPLICATION_DEVELOPMENT_SETTINGS',
      privacy: 'android.settings.PRIVACY_SETTINGS',
      apps: 'android.settings.APPLICATION_SETTINGS',
    };
    const action = ACTION_MAP[target] || 'android.settings.SETTINGS';
    if (!SERIAL_RE.test(serial)) {
      res.writeHead(400); res.end(JSON.stringify({ ok: false, error: 'Invalid device serial' })); return;
    }
    try {
      await execFileAsync('adb', ['-s', serial, 'shell', 'am', 'start', '-a', action], { timeout: 6000 });
      res.writeHead(200); res.end(JSON.stringify({ ok: true, action }));
    } catch (e) {
      res.writeHead(500); res.end(JSON.stringify({ ok: false, error: e.message }));
    }
    return;
  }

  res.writeHead(404); res.end();
});

server.on('upgrade', async (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\\r\\n' +
    'Upgrade: websocket\\r\\n' +
    'Connection: Upgrade\\r\\n' +
    'Sec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n'
  );

  let activeSerial = null;
  let streaming = false;
  let shellProc = null;
  let recProc = null;
  let ffProc = null;
  let capturing = false;
  let currentQuality = 'balanced';
  const ffmpegAvailable = await hasBin('ffmpeg', ['-version']);

  const cleanup = () => {
    streaming = false;
    try { shellProc?.kill(); } catch {}
    try { recProc?.kill(); } catch {}
    try { ffProc?.kill(); } catch {}
    shellProc = null; recProc = null; ffProc = null;
  };

  const startPersistentShell = (serial) => {
    try { shellProc?.kill(); } catch {}
    shellProc = spawn('adb', ['-s', serial, 'shell'], { stdio: ['pipe', 'ignore', 'ignore'] });
  };

  const sendShellCmd = (cmd) => {
    if (shellProc && shellProc.stdin.writable) {
      shellProc.stdin.write(cmd + '\\n');
    }
  };

  const getPreset = (q) => q === 'high' ? ['1080x2400', '6000000', '30'] : q === 'fast' ? ['540x1200', '1500000', '24'] : ['720x1600', '3500000', '30'];

  const startHighFpsStream = (serial, quality) => {
    if (!streaming || !ffmpegAvailable) return false;
    const [size, bitrate, fps] = getPreset(quality);
    let sentFrames = 0;
    let fallbackTriggered = false;
    const triggerFallback = () => {
      if (fallbackTriggered || !streaming || socket.destroyed) return;
      fallbackTriggered = true;
      try { recProc?.kill(); } catch {}
      try { ffProc?.kill(); } catch {}
      pumpScreencapFallback();
    };

    recProc = spawn('adb', [
      '-s', serial, 'exec-out', 'screenrecord',
      '--output-format=h264', '--bit-rate=' + bitrate, '--size=' + size, '--time-limit=180', '-'
    ]);
    ffProc = spawn('ffmpeg', [
      '-fflags', 'nobuffer', '-flags', 'low_delay',
      '-f', 'h264', '-i', 'pipe:0',
      '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '6', '-r', fps, 'pipe:1'
    ]);
    recProc.stdout.pipe(ffProc.stdin);
    recProc.on('error', triggerFallback);
    ffProc.on('error', triggerFallback);

    const watchdog = setTimeout(() => {
      if (sentFrames === 0) triggerFallback();
    }, 2800);

    let mjpegBuf = Buffer.alloc(0);
    ffProc.stdout.on('data', (chunk) => {
      if (!streaming || socket.destroyed) return;
      mjpegBuf = Buffer.concat([mjpegBuf, chunk]);
      while (true) {
        const start = mjpegBuf.indexOf(Buffer.from([0xFF, 0xD8]));
        if (start === -1) { mjpegBuf = Buffer.alloc(0); break; }
        const end = mjpegBuf.indexOf(Buffer.from([0xFF, 0xD9]), start + 2);
        if (end === -1) { if (start > 0) mjpegBuf = mjpegBuf.subarray(start); break; }
        const frame = mjpegBuf.subarray(start, end + 2);
        mjpegBuf = mjpegBuf.subarray(end + 2);
        sentFrames += 1;
        socket.write(encodeWsFrame(0x2, frame));
      }
    });

    recProc.on('close', () => {
      clearTimeout(watchdog);
      try { ffProc?.kill(); } catch {}
      if (fallbackTriggered) return;
      if (sentFrames === 0) {
        triggerFallback();
        return;
      }
      if (streaming && !socket.destroyed) {
        setTimeout(() => startHighFpsStream(serial, currentQuality), 120);
      }
    });
    return true;
  };

  const pumpScreencapFallback = async () => {
    if (!streaming || !activeSerial || capturing || socket.destroyed) return;
    capturing = true;
    try {
      const { stdout } = await execFileAsync('adb', ['-s', activeSerial, 'exec-out', 'screencap', '-p'], {
        encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 3000,
      });
      if (!socket.destroyed && stdout?.length > 0) {
        socket.write(encodeWsFrame(0x2, stdout));
      }
    } catch {}
    capturing = false;
    if (streaming && !socket.destroyed) setTimeout(pumpScreencapFallback, 30);
  };

  attachWsDecoder(socket, (rawText) => {
    try {
      const msg = JSON.parse(rawText);
      if (msg.type === 'start' && SERIAL_RE.test(msg.serial || '')) {
        cleanup();
        activeSerial = msg.serial;
        currentQuality = msg.quality || 'balanced';
        streaming = true;
        startPersistentShell(activeSerial);
        if (!startHighFpsStream(activeSerial, currentQuality)) {
          pumpScreencapFallback();
        }
      } else if (msg.type === 'stop') {
        cleanup();
      } else if (activeSerial && msg.type === 'tap') {
        sendShellCmd('input tap ' + Math.round(msg.x) + ' ' + Math.round(msg.y));
      } else if (activeSerial && msg.type === 'swipe') {
        const dur = Math.min(1500, Math.max(80, Math.round(msg.duration || 180)));
        sendShellCmd('input swipe ' + Math.round(msg.x1) + ' ' + Math.round(msg.y1) + ' ' + Math.round(msg.x2) + ' ' + Math.round(msg.y2) + ' ' + dur);
      } else if (activeSerial && msg.type === 'key' && ALLOWED_KEYCODES.has(msg.keycode)) {
        sendShellCmd('input keyevent ' + msg.keycode);
      } else if (activeSerial && msg.type === 'text' && typeof msg.text === 'string') {
        const safe = msg.text.slice(0, 120).replace(/\\\\/g, '\\\\\\\\').replace(/ /g, '%s').replace(/(["'<>|;&$\`()])/g, '\\\\$1');
        if (safe) sendShellCmd('input text ' + safe);
      }
    } catch {}
  }, cleanup);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('LocalDesk Real-Time Android Bridge listening on ws://127.0.0.1:' + PORT);
  console.log('Keep this terminal open while mirroring & controlling your Android device.');
});
`;

function safeSend(ws: WebSocket, payload: Record<string, unknown>) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastToRoom(roomCode: string, senderPeerId: string | null, payload: Record<string, unknown>) {
  const room = rooms.get(roomCode);
  if (!room) return;
  for (const [peerId, client] of room.entries()) {
    if (peerId !== senderPeerId) {
      safeSend(client.ws, payload);
    }
  }
}

function getRoomPeerSummaries(roomCode: string): PeerMetadata[] {
  const room = rooms.get(roomCode);
  if (!room) return [];
  return Array.from(room.values()).map((c) => c.meta);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size, timestamp: Date.now() });
  });

  app.get('/api/session-info', (req, res) => {
    const forwardedProto = req.headers['x-forwarded-proto'] as string | undefined;
    const proto = forwardedProto || req.protocol || 'http';
    const host = req.headers.host || `localhost:${PORT}`;
    const detectedUrl = `${proto}://${host}`;
    const appUrl = process.env.APP_URL || detectedUrl;

    const nets = os.networkInterfaces();
    const rawLanIps: string[] = [];
    for (const [ifaceName, iface] of Object.entries(nets)) {
      if (!iface) continue;
      if (/^(docker|br-|veth|virbr|utun|tun|wg)/i.test(ifaceName)) continue;
      for (const info of iface) {
        if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.')) {
          rawLanIps.push(info.address);
        }
      }
    }
    const lanScore = (ip: string) =>
      ip.startsWith('192.168.') ? 3 : ip.startsWith('10.') ? 2 : ip.startsWith('172.17.') ? 0 : 1;
    const lanUrls = rawLanIps
      .sort((a, b) => lanScore(b) - lanScore(a))
      .map((ip) => `${proto}://${ip}:${PORT}`);
    res.json({ appUrl, detectedUrl, lanUrls });
  });

  app.get('/api/adb/status', async (_req, res) => {
    const available = await checkBinary('adb', ['version']);
    const highFps = available ? await checkBinary('ffmpeg', ['-version']) : false;
    const devices = available ? await listAdbDevices() : [];
    res.json({ available, highFps, devices });
  });

  app.post('/api/adb/pair', async (req, res) => {
    const address = String(req.body?.address || '').trim();
    const code = String(req.body?.code || '').trim();
    if (!HOST_PORT_RE.test(address) || !PAIR_CODE_RE.test(code)) {
      res.status(400).json({ ok: false, error: 'Invalid IP:port or pairing code format.' });
      return;
    }
    try {
      const { stdout } = await execFileAsync('adb', ['pair', address, code], { timeout: 10000 });
      res.json({ ok: true, output: stdout.trim() });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'ADB pair failed' });
    }
  });

  app.post('/api/adb/connect', async (req, res) => {
    const address = String(req.body?.address || '').trim();
    if (!HOST_PORT_RE.test(address)) {
      res.status(400).json({ ok: false, error: 'Invalid IP:port address.' });
      return;
    }
    try {
      const { stdout } = await execFileAsync('adb', ['connect', address], { timeout: 8000 });
      const devices = await listAdbDevices();
      res.json({ ok: true, output: stdout.trim(), devices });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'ADB connect failed' });
    }
  });

  app.get('/api/adb/ls', async (req, res) => {
    const serial = String(req.query.serial || '');
    const targetPath = String(req.query.path || '/sdcard/Download');
    if (!SERIAL_RE.test(serial) || !ADB_PATH_RE.test(targetPath)) {
      res.status(400).json({ ok: false, error: 'Invalid device serial or path.' });
      return;
    }
    try {
      const { stdout } = await execFileAsync('adb', ['-s', serial, 'shell', 'ls', '-la', targetPath], {
        timeout: 5000,
      });
      res.json({ ok: true, path: targetPath, entries: parseAdbLsOutput(stdout, targetPath) });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to list directory' });
    }
  });

  app.get('/api/adb/pull', async (req, res) => {
    const serial = String(req.query.serial || '');
    const targetPath = String(req.query.path || '');
    if (!SERIAL_RE.test(serial) || !ADB_PATH_RE.test(targetPath)) {
      res.status(400).send('Invalid device serial or path.');
      return;
    }
    const baseName = path.basename(targetPath);
    const tmpPath = path.join(os.tmpdir(), `airdesk_pull_${Date.now()}_${baseName.replace(/[^a-zA-Z0-9._-]/g, '_')}`);
    try {
      await execFileAsync('adb', ['-s', serial, 'pull', targetPath, tmpPath], { timeout: 30000 });
      const data = fs.readFileSync(tmpPath);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}"`);
      res.send(data);
    } catch (err) {
      res.status(500).send(err instanceof Error ? err.message : 'ADB pull failed');
    } finally {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
    }
  });

  app.post('/api/adb/push', express.raw({ type: '*/*', limit: '50mb' }), async (req, res) => {
    const serial = String(req.headers['x-adb-serial'] || '');
    const rawName = String(req.headers['x-file-name'] || 'upload.bin');
    const destDir = String(req.headers['x-adb-dest'] || '/sdcard/Download');
    const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!SERIAL_RE.test(serial) || !ADB_PATH_RE.test(destDir) || !Buffer.isBuffer(req.body)) {
      res.status(400).json({ ok: false, error: 'Invalid device serial, destination, or payload' });
      return;
    }
    const cleanDest = destDir.endsWith('/') ? destDir.slice(0, -1) : destDir;
    const tmpPath = path.join(os.tmpdir(), `airdesk_${Date.now()}_${safeName}`);
    try {
      fs.writeFileSync(tmpPath, req.body);
      await execFileAsync('adb', ['-s', serial, 'push', tmpPath, `${cleanDest}/${safeName}`], {
        timeout: 30000,
      });
      res.json({ ok: true, path: `${cleanDest}/${safeName}` });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'ADB push failed' });
    } finally {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
    }
  });

  app.post('/api/adb/open-settings', async (req, res) => {
    const serial = String(req.body?.serial || '');
    const target = String(req.body?.target || 'cast');
    const ACTION_MAP: Record<string, string> = {
      cast: 'android.settings.CAST_SETTINGS',
      display: 'android.settings.DISPLAY_SETTINGS',
      dev_options: 'android.settings.APPLICATION_DEVELOPMENT_SETTINGS',
      privacy: 'android.settings.PRIVACY_SETTINGS',
      apps: 'android.settings.APPLICATION_SETTINGS',
    };
    const action = ACTION_MAP[target] || 'android.settings.SETTINGS';
    if (!SERIAL_RE.test(serial)) {
      res.status(400).json({ ok: false, error: 'Invalid device serial.' });
      return;
    }
    try {
      await execFileAsync('adb', ['-s', serial, 'shell', 'am', 'start', '-a', action], { timeout: 6000 });
      res.json({ ok: true, action });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to open Android settings',
      });
    }
  });

  app.get('/api/adb/bridge-script', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="airdesk-local-bridge.mjs"');
    res.send(LOCAL_BRIDGE_SCRIPT);
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const adbWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const urlPath = (req.url || '').split('?')[0];
    if (urlPath === '/ws') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } else if (urlPath === '/ws-adb') {
      adbWss.handleUpgrade(req, socket, head, (ws) => {
        adbWss.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
  });

  adbWss.on('connection', async (ws) => {
    let activeSerial: string | null = null;
    let streaming = false;
    let capturing = false;
    let currentQuality: unknown = 'balanced';
    let shellProc: ChildProcess | null = null;
    let recProc: ChildProcess | null = null;
    let ffProc: ChildProcess | null = null;
    const ffmpegAvailable = await checkBinary('ffmpeg', ['-version']);

    const cleanup = () => {
      streaming = false;
      try {
        shellProc?.kill();
      } catch {
        // ignore
      }
      try {
        recProc?.kill();
      } catch {
        // ignore
      }
      try {
        ffProc?.kill();
      } catch {
        // ignore
      }
      shellProc = null;
      recProc = null;
      ffProc = null;
    };

    const startPersistentShell = (serial: string) => {
      try {
        shellProc?.kill();
      } catch {
        // ignore
      }
      shellProc = spawn('adb', ['-s', serial, 'shell'], { stdio: ['pipe', 'ignore', 'ignore'] });
    };

    const sendShellCmd = (cmd: string) => {
      if (shellProc && shellProc.stdin && shellProc.stdin.writable) {
        shellProc.stdin.write(`${cmd}\n`);
      }
    };

    const startHighFpsStream = (serial: string, quality: unknown): boolean => {
      if (!streaming || !ffmpegAvailable) return false;
      const preset = getQualityPreset(quality);
      let sentFrames = 0;
      let fallbackTriggered = false;
      const triggerFallback = () => {
        if (fallbackTriggered || !streaming || ws.readyState !== WebSocket.OPEN) return;
        fallbackTriggered = true;
        try {
          recProc?.kill();
        } catch {
          // ignore
        }
        try {
          ffProc?.kill();
        } catch {
          // ignore
        }
        pumpScreencapFallback();
      };

      recProc = spawn('adb', [
        '-s',
        serial,
        'exec-out',
        'screenrecord',
        '--output-format=h264',
        `--bit-rate=${preset.bitrate}`,
        `--size=${preset.size}`,
        '--time-limit=180',
        '-',
      ]);
      ffProc = spawn('ffmpeg', [
        '-fflags',
        'nobuffer',
        '-flags',
        'low_delay',
        '-f',
        'h264',
        '-i',
        'pipe:0',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        '-q:v',
        '6',
        '-r',
        preset.fps,
        'pipe:1',
      ]);
      recProc.stdout?.pipe(ffProc.stdin!);
      recProc.on('error', triggerFallback);
      ffProc.on('error', triggerFallback);

      const watchdog = setTimeout(() => {
        if (sentFrames === 0) triggerFallback();
      }, 2800);

      let mjpegBuf = Buffer.alloc(0);
      ffProc.stdout?.on('data', (chunk: Buffer) => {
        if (!streaming || ws.readyState !== WebSocket.OPEN) return;
        mjpegBuf = Buffer.concat([mjpegBuf, chunk]);
        while (true) {
          const start = mjpegBuf.indexOf(Buffer.from([0xff, 0xd8]));
          if (start === -1) {
            mjpegBuf = Buffer.alloc(0);
            break;
          }
          const end = mjpegBuf.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
          if (end === -1) {
            if (start > 0) mjpegBuf = mjpegBuf.subarray(start);
            break;
          }
          const frame = mjpegBuf.subarray(start, end + 2);
          mjpegBuf = mjpegBuf.subarray(end + 2);
          sentFrames += 1;
          ws.send(frame);
        }
      });

      recProc.on('close', () => {
        clearTimeout(watchdog);
        try {
          ffProc?.kill();
        } catch {
          // ignore
        }
        if (fallbackTriggered) return;
        if (sentFrames === 0) {
          triggerFallback();
          return;
        }
        if (streaming && ws.readyState === WebSocket.OPEN) {
          setTimeout(() => startHighFpsStream(serial, currentQuality), 120);
        }
      });
      return true;
    };

    const pumpScreencapFallback = async () => {
      if (!streaming || !activeSerial || capturing || ws.readyState !== WebSocket.OPEN) return;
      capturing = true;
      try {
        const { stdout } = await execFileAsync(
          'adb',
          ['-s', activeSerial, 'exec-out', 'screencap', '-p'],
          {
            encoding: 'buffer',
            maxBuffer: 16 * 1024 * 1024,
            timeout: 3000,
          }
        );
        if (ws.readyState === WebSocket.OPEN && stdout && stdout.length > 0) {
          ws.send(stdout);
        }
      } catch {
        // Skip dropped frame
      }
      capturing = false;
      if (streaming && ws.readyState === WebSocket.OPEN) {
        setTimeout(pumpScreencapFallback, 30);
      }
    };

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        const type = String(msg.type || '');
        if (type === 'start' && typeof msg.serial === 'string' && SERIAL_RE.test(msg.serial)) {
          cleanup();
          activeSerial = msg.serial;
          currentQuality = msg.quality || 'balanced';
          streaming = true;
          startPersistentShell(activeSerial);
          if (!startHighFpsStream(activeSerial, currentQuality)) {
            pumpScreencapFallback();
          }
        } else if (type === 'stop') {
          cleanup();
        } else if (activeSerial && type === 'tap') {
          const x = Math.max(0, Math.round(Number(msg.x) || 0));
          const y = Math.max(0, Math.round(Number(msg.y) || 0));
          sendShellCmd(`input tap ${x} ${y}`);
        } else if (activeSerial && type === 'swipe') {
          const x1 = Math.max(0, Math.round(Number(msg.x1) || 0));
          const y1 = Math.max(0, Math.round(Number(msg.y1) || 0));
          const x2 = Math.max(0, Math.round(Number(msg.x2) || 0));
          const y2 = Math.max(0, Math.round(Number(msg.y2) || 0));
          const dur = Math.min(1500, Math.max(80, Math.round(Number(msg.duration) || 180)));
          sendShellCmd(`input swipe ${x1} ${y1} ${x2} ${y2} ${dur}`);
        } else if (activeSerial && type === 'key' && typeof msg.keycode === 'string' && ALLOWED_KEYCODES.has(msg.keycode)) {
          sendShellCmd(`input keyevent ${msg.keycode}`);
        } else if (activeSerial && type === 'text' && typeof msg.text === 'string') {
          const escaped = escapeAdbText(msg.text.slice(0, 120));
          if (escaped) {
            sendShellCmd(`input text ${escaped}`);
          }
        }
      } catch {
        // Ignore malformed ADB input messages
      }
    });

    ws.on('close', cleanup);
  });

  wss.on('connection', (ws) => {
    let currentClient: ConnectedClient | null = null;

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        const type = msg.type as string;

        if (type === 'ping') {
          safeSend(ws, { type: 'pong', clientTime: msg.clientTime, serverTime: Date.now() });
          return;
        }

        if (type === 'room:join') {
          const roomCode = String(msg.roomCode || '').trim().toUpperCase().slice(0, 16);
          const meta = msg.meta as PeerMetadata | undefined;
          if (!roomCode || !meta?.peerId || !meta?.role) {
            safeSend(ws, { type: 'error', message: 'Invalid room join payload' });
            return;
          }

          if (currentClient) {
            const oldRoom = rooms.get(currentClient.roomCode);
            if (oldRoom) {
              oldRoom.delete(currentClient.meta.peerId);
              broadcastToRoom(currentClient.roomCode, currentClient.meta.peerId, {
                type: 'peer:left',
                peerId: currentClient.meta.peerId,
                peers: getRoomPeerSummaries(currentClient.roomCode),
              });
              if (oldRoom.size === 0) rooms.delete(currentClient.roomCode);
            }
          }

          let room = rooms.get(roomCode);
          if (!room) {
            room = new Map();
            rooms.set(roomCode, room);
          }

          if (!room.has(meta.peerId) && room.size >= 2) {
            safeSend(ws, {
              type: 'room:full',
              roomCode,
              message: 'This pairing code is already in use by two connected devices.',
            });
            return;
          }

          currentClient = {
            ws,
            roomCode,
            meta,
            joinedAt: Date.now(),
          };
          room.set(meta.peerId, currentClient);

          safeSend(ws, {
            type: 'room:state',
            roomCode,
            peers: getRoomPeerSummaries(roomCode),
          });

          broadcastToRoom(roomCode, meta.peerId, {
            type: 'peer:joined',
            peer: meta,
            peers: getRoomPeerSummaries(roomCode),
          });
          return;
        }

        if (!currentClient) return;

        if (type === 'room:leave') {
          const room = rooms.get(currentClient.roomCode);
          if (room) {
            room.delete(currentClient.meta.peerId);
            broadcastToRoom(currentClient.roomCode, currentClient.meta.peerId, {
              type: 'peer:left',
              peerId: currentClient.meta.peerId,
              peers: getRoomPeerSummaries(currentClient.roomCode),
            });
            if (room.size === 0) rooms.delete(currentClient.roomCode);
          }
          currentClient = null;
          return;
        }

        if (type === 'peer:update_meta') {
          const patch = msg.meta as Partial<PeerMetadata>;
          currentClient.meta = { ...currentClient.meta, ...patch, peerId: currentClient.meta.peerId };
          broadcastToRoom(currentClient.roomCode, currentClient.meta.peerId, {
            type: 'peer:updated',
            peer: currentClient.meta,
            peers: getRoomPeerSummaries(currentClient.roomCode),
          });
          return;
        }

        if (
          type === 'crypto:pubkey' ||
          type === 'webrtc:offer' ||
          type === 'webrtc:answer' ||
          type === 'webrtc:ice' ||
          type === 'e2ee:envelope' ||
          type === 'e2ee:ack'
        ) {
          const targetPeerId = msg.targetPeerId as string | undefined;
          const room = rooms.get(currentClient.roomCode);
          if (!room) return;

          const outbound = {
            ...msg,
            fromPeerId: currentClient.meta.peerId,
          };

          if (targetPeerId && room.has(targetPeerId)) {
            safeSend(room.get(targetPeerId)!.ws, outbound);
          } else {
            broadcastToRoom(currentClient.roomCode, currentClient.meta.peerId, outbound);
          }
        }
      } catch {
        // Ignore malformed packets safely
      }
    });

    ws.on('close', () => {
      if (!currentClient) return;
      const room = rooms.get(currentClient.roomCode);
      if (!room) return;
      room.delete(currentClient.meta.peerId);
      broadcastToRoom(currentClient.roomCode, currentClient.meta.peerId, {
        type: 'peer:left',
        peerId: currentClient.meta.peerId,
        peers: getRoomPeerSummaries(currentClient.roomCode),
      });
      if (room.size === 0) {
        rooms.delete(currentClient.roomCode);
      }
      currentClient = null;
    });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`LocalDesk bridge listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start LocalDesk server:', err);
  process.exit(1);
});
