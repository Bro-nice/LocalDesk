import 'dotenv/config';
import { execFile, spawn, ChildProcess } from 'child_process';
import crypto from 'crypto';
import express, { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import http from 'http';
import https from 'https';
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
const CONTROL_TOKEN =
  (process.env.LOCALDESK_CONTROL_TOKEN || '').trim() || crypto.randomBytes(32).toString('hex');
const MAX_MJPEG_BUF = 8 * 1024 * 1024;
const WS_JOIN_WINDOW_MS = 60_000;
const WS_JOIN_MAX_ATTEMPTS = 15;

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isLoopbackIp(rawIp: string | undefined): boolean {
  const ip = (rawIp || '').trim();
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function isLanIpHost(hostname: string): boolean {
  return (
    hostname.startsWith('192.168.') ||
    hostname.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
  );
}

function getTrustedAppUrlHost(): string | null {
  const raw = (process.env.APP_URL || '').trim();
  if (!raw || raw === 'MY_APP_URL') return null;
  try {
    return new URL(raw).host.toLowerCase();
  } catch {
    return null;
  }
}

function isTrustedHostRequest(req: http.IncomingMessage): boolean {
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const hostname = hostHeader.replace(/:\d+$/, '');
  if (isLanIpHost(hostname)) return false;
  if (
    isLoopbackIp(req.socket?.remoteAddress) &&
    (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]')
  ) {
    return true;
  }
  const appHost = getTrustedAppUrlHost();
  if (appHost && hostHeader === appHost) {
    return true;
  }
  return false;
}

function isAllowedOrigin(origin: string | undefined, hostHeader: string): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const originHost = parsed.host.toLowerCase();
    const originHostname = parsed.hostname.toLowerCase();
    if (hostHeader && originHost === hostHeader.toLowerCase()) return true;
    if (originHostname === 'localhost' || originHostname === '127.0.0.1' || originHostname === '[::1]') {
      return true;
    }
    const appHost = getTrustedAppUrlHost();
    if (appHost && originHost === appHost) return true;
    if (originHostname.endsWith('.run.app')) return true;
    return false;
  } catch {
    return false;
  }
}

function extractBearerToken(req: http.IncomingMessage): string {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const alt = req.headers['x-localdesk-token'];
  return typeof alt === 'string' ? alt.trim() : '';
}

function requireControlAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!timingSafeEqualStr(token, CONTROL_TOKEN)) {
    res.status(401).json({ ok: false, error: 'Host authorization required' });
    return;
  }
  next();
}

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

interface NativeAndroidClient {
  serial: string;
  code: string;
  authHash: string;
  model: string;
  width: number;
  height: number;
  ws: WebSocket;
  viewerWs: WebSocket | null;
}

const rooms = new Map<string, Map<string, ConnectedClient>>();
const roomAuthHashes = new Map<string, string>();
const wsJoinAttempts = new Map<string, number[]>();
const nativeAndroidPhones = new Map<string, NativeAndroidClient>();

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

interface MdnsServiceEntry {
  instance: string;
  serviceType: string;
  hostPort: string;
  ip: string;
  port: string;
}

function parseAdbQrPayload(qrPayload: string): { service: string; password: string } | null {
  const raw = String(qrPayload || '').trim();
  if (!raw.toUpperCase().startsWith('WIFI:')) return null;
  const body = raw.slice(5);
  const fields: Record<string, string> = {};
  for (const part of body.split(';')) {
    if (!part) continue;
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim().toUpperCase();
    const v = part.slice(idx + 1).trim();
    fields[k] = v;
  }
  if ((fields.T || '').toUpperCase() !== 'ADB') return null;
  const service = (fields.S || '').trim();
  const password = (fields.P || '').trim();
  if (!/^[a-zA-Z0-9._\-]{2,96}$/.test(service) || !/^[a-zA-Z0-9!@#$%^&*._\-]{4,32}$/.test(password)) {
    return null;
  }
  return { service, password };
}

async function listMdnsServices(): Promise<MdnsServiceEntry[]> {
  try {
    const { stdout } = await execFileAsync('adb', ['mdns', 'services'], { timeout: 3000 });
    const entries: MdnsServiceEntry[] = [];
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('List of')) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 3) continue;
      const instance = parts[0];
      const serviceType = parts[1];
      const hostPort = parts[2];
      const match = hostPort.match(/^(\[?[0-9a-fA-F.:]+\]?):(\d{1,5})$/);
      if (!match) continue;
      entries.push({
        instance,
        serviceType,
        hostPort,
        ip: match[1],
        port: match[2],
      });
    }
    const isIpv4 = (ip: string) => /^\d+\.\d+\.\d+\.\d+$/.test(ip);
    return entries.sort((a, b) => Number(isIpv4(b.ip)) - Number(isIpv4(a.ip)));
  } catch {
    return [];
  }
}

async function waitForMdnsService(
  predicate: (entry: MdnsServiceEntry) => boolean,
  attempts = 8,
  delayMs = 450
): Promise<MdnsServiceEntry | null> {
  for (let i = 0; i < attempts; i++) {
    const list = await listMdnsServices();
    const hit = list.find(predicate);
    if (hit) return hit;
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return null;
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

interface DesktopInputPayload {
  action: 'move' | 'click' | 'scroll' | 'key' | 'text' | 'delta_move';
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  button?: 'left' | 'right';
  deltaY?: number;
  key?:
    | 'enter'
    | 'backspace'
    | 'escape'
    | 'tab'
    | 'space'
    | 'arrow_left'
    | 'arrow_right'
    | 'arrow_up'
    | 'arrow_down'
    | 'media_play_pause'
    | 'media_next'
    | 'media_prev'
    | 'vol_up'
    | 'vol_down'
    | 'vol_mute';
  text?: string;
}

async function executeDesktopInput(payload: DesktopInputPayload): Promise<{ ok: boolean; error?: string }> {
  const action = payload.action;
  const nx = Math.max(0, Math.min(1, Number(payload.x ?? 0.5) || 0.5));
  const ny = Math.max(0, Math.min(1, Number(payload.y ?? 0.5) || 0.5));
  const dx = Math.max(-400, Math.min(400, Math.round(Number(payload.dx ?? 0) || 0)));
  const dy = Math.max(-400, Math.min(400, Math.round(Number(payload.dy ?? 0) || 0)));
  const plat = process.platform;

  try {
    if (plat === 'linux') {
      if (action === 'move' || action === 'click') {
        if (payload.x !== undefined || payload.y !== undefined) {
          const { stdout } = await execFileAsync('xdotool', ['getdisplaygeometry'], { timeout: 1200 });
          const [sw, sh] = stdout.trim().split(/\s+/).map((n) => parseInt(n, 10) || 1920);
          const px = Math.round(nx * (sw || 1920));
          const py = Math.round(ny * (sh || 1080));
          await execFileAsync('xdotool', ['mousemove', String(px), String(py)], { timeout: 1200 });
        }
        if (action === 'click') {
          const btn = payload.button === 'right' ? '3' : '1';
          await execFileAsync('xdotool', ['click', btn], { timeout: 1200 });
        }
      } else if (action === 'delta_move') {
        await execFileAsync('xdotool', ['mousemove_relative', '--', String(dx), String(dy)], { timeout: 1200 });
      } else if (action === 'scroll') {
        const dir = Number(payload.deltaY ?? 0) > 0 ? '5' : '4';
        await execFileAsync('xdotool', ['click', dir], { timeout: 1200 });
      } else if (action === 'key' && payload.key) {
        const map: Record<string, string> = {
          enter: 'Return',
          backspace: 'BackSpace',
          escape: 'Escape',
          tab: 'Tab',
          space: 'space',
          arrow_left: 'Left',
          arrow_right: 'Right',
          arrow_up: 'Up',
          arrow_down: 'Down',
          media_play_pause: 'XF86AudioPlay',
          media_next: 'XF86AudioNext',
          media_prev: 'XF86AudioPrev',
          vol_up: 'XF86AudioRaiseVolume',
          vol_down: 'XF86AudioLowerVolume',
          vol_mute: 'XF86AudioMute',
        };
        if (map[payload.key]) {
          await execFileAsync('xdotool', ['key', map[payload.key]], { timeout: 1200 });
        }
      } else if (action === 'text' && typeof payload.text === 'string') {
        const clean = payload.text.replace(/[\r\n\0]/g, '').slice(0, 80);
        if (clean) {
          await execFileAsync('xdotool', ['type', '--clearmodifiers', clean], { timeout: 1500 });
        }
      }
      return { ok: true };
    }

    if (plat === 'darwin') {
      if (action === 'move' || action === 'click') {
        const pyScript = `import Quartz\nb=Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())\nx=b.origin.x+${nx}*b.size.width\ny=b.origin.y+${ny}*b.size.height\nQuartz.CGEventPost(Quartz.kCGHIDEventTap,Quartz.CGEventCreateMouseEvent(None,Quartz.kCGEventMouseMoved,(x,y),0))\n` +
          (action === 'click'
            ? `dn=${payload.button === 'right' ? 'Quartz.kCGEventRightMouseDown' : 'Quartz.kCGEventLeftMouseDown'}\nup=${payload.button === 'right' ? 'Quartz.kCGEventRightMouseUp' : 'Quartz.kCGEventLeftMouseUp'}\nbt=${payload.button === 'right' ? '1' : '0'}\nQuartz.CGEventPost(Quartz.kCGHIDEventTap,Quartz.CGEventCreateMouseEvent(None,dn,(x,y),bt))\nQuartz.CGEventPost(Quartz.kCGHIDEventTap,Quartz.CGEventCreateMouseEvent(None,up,(x,y),bt))\n`
            : '');
        await execFileAsync('python3', ['-c', pyScript], { timeout: 1500 });
      } else if (action === 'delta_move') {
        const pyScript = `import Quartz\nloc=Quartz.CGEventGetLocation(Quartz.CGEventCreate(None))\nQuartz.CGEventPost(Quartz.kCGHIDEventTap,Quartz.CGEventCreateMouseEvent(None,Quartz.kCGEventMouseMoved,(loc.x+${dx},loc.y+${dy}),0))\n`;
        await execFileAsync('python3', ['-c', pyScript], { timeout: 1500 });
      } else if (action === 'key' && payload.key) {
        if (payload.key === 'vol_up' || payload.key === 'vol_down' || payload.key === 'vol_mute') {
          const cmd =
            payload.key === 'vol_up'
              ? 'set volume output volume ((output volume of (get volume settings)) + 6)'
              : payload.key === 'vol_down'
              ? 'set volume output volume ((output volume of (get volume settings)) - 6)'
              : 'set volume output muted (not (output muted of (get volume settings)))';
          await execFileAsync('osascript', ['-e', cmd], { timeout: 1200 });
        } else {
          const codeMap: Record<string, number> = {
            enter: 36,
            backspace: 51,
            escape: 53,
            tab: 48,
            space: 49,
            media_play_pause: 49,
            arrow_left: 123,
            arrow_right: 124,
            arrow_down: 125,
            arrow_up: 126,
            media_prev: 123,
            media_next: 124,
          };
          const kc = codeMap[payload.key];
          if (kc !== undefined) {
            await execFileAsync('osascript', ['-e', `tell application "System Events" to key code ${kc}`], {
              timeout: 1200,
            });
          }
        }
      } else if (action === 'text' && typeof payload.text === 'string') {
        const clean = payload.text.replace(/[\r\n\0]/g, '').slice(0, 80);
        if (clean) {
          await execFileAsync(
            'osascript',
            ['-e', 'on run argv', '-e', 'tell application "System Events" to keystroke (item 1 of argv)', '-e', 'end run', clean],
            { timeout: 1500 }
          );
        }
      }
      return { ok: true };
    }

    if (plat === 'win32') {
      let ps = '';
      if (action === 'move' || action === 'click') {
        const ax = Math.round(nx * 65535);
        const ay = Math.round(ny * 65535);
        ps = `Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(int f,int x,int y,int d,int e);' -Name U -Namespace W;` +
          `$fx=[W.U]; $fx::mouse_event(0x8001,${ax},${ay},0,0);` +
          (action === 'click'
            ? payload.button === 'right'
              ? `$fx::mouse_event(0x0008,0,0,0,0); $fx::mouse_event(0x0010,0,0,0,0);`
              : `$fx::mouse_event(0x0002,0,0,0,0); $fx::mouse_event(0x0004,0,0,0,0);`
            : '');
      } else if (action === 'delta_move') {
        ps = `Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(int f,int x,int y,int d,int e);' -Name U -Namespace W; [W.U]::mouse_event(0x0001,${dx},${dy},0,0);`;
      } else if (action === 'key' && payload.key) {
        const vkMap: Record<string, number> = {
          media_play_pause: 0xB3,
          media_next: 0xB0,
          media_prev: 0xB1,
          vol_up: 0xAF,
          vol_down: 0xAE,
          vol_mute: 0xAD,
        };
        const skMap: Record<string, string> = {
          enter: '{ENTER}',
          backspace: '{BS}',
          escape: '{ESC}',
          tab: '{TAB}',
          space: ' ',
          arrow_left: '{LEFT}',
          arrow_right: '{RIGHT}',
          arrow_up: '{UP}',
          arrow_down: '{DOWN}',
        };
        if (vkMap[payload.key]) {
          const vk = vkMap[payload.key];
          ps = `Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte v,byte s,int f,int e);' -Name K -Namespace W; [W.K]::keybd_event(${vk},0,0,0); [W.K]::keybd_event(${vk},0,2,0);`;
        } else if (skMap[payload.key]) {
          ps = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${skMap[payload.key]}');`;
        }
      } else if (action === 'text' && typeof payload.text === 'string') {
        const clean = payload.text.replace(/[\r\n\0]/g, '').slice(0, 80);
        if (clean) {
          const b64Text = Buffer.from(clean, 'utf8').toString('base64');
          ps = `Add-Type -AssemblyName System.Windows.Forms; $t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64Text}')); $esc=[Text.RegularExpressions.Regex]::Replace($t,'([+^%~(){}\\[\\]])','{$1}'); [System.Windows.Forms.SendKeys]::SendWait($esc);`;
        }
      }
      if (ps) {
        const enc = Buffer.from(ps, 'utf16le').toString('base64');
        await execFileAsync('powershell', ['-NoProfile', '-EncodedCommand', enc], { timeout: 2000 });
      }
      return { ok: true };
    }

    return { ok: false, error: 'Unsupported OS platform' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Desktop input failed' };
  }
}

interface SmartViewTarget {
  name: string;
  protocol: string;
  address?: string;
}

async function probeSmartViewStatus() {
  const plat = process.platform;
  const hostName = os.hostname() || 'LocalDesk-PC';
  let receiverAvailable = false;
  let receiverMode = 'browser-cast';
  const discoveredDisplays: SmartViewTarget[] = [];

  try {
    if (plat === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell',
        ['-NoProfile', '-Command', '(Get-WindowsCapability -Online | Where-Object Name -like "App.WirelessDisplay.Connect*").State'],
        { timeout: 2000 }
      ).catch(() => ({ stdout: '' }));
      if (stdout.toLowerCase().includes('installed')) {
        receiverAvailable = true;
        receiverMode = 'miracast-windows';
      }
    } else if (plat === 'darwin') {
      receiverAvailable = true;
      receiverMode = 'airplay-macos';
    } else if (plat === 'linux') {
      const hasNd = await checkBinary('gnome-network-displays', ['--help']);
      if (hasNd) {
        receiverAvailable = true;
        receiverMode = 'miracast-linux';
      }
      const { stdout } = await execFileAsync('avahi-browse', ['-atrp'], { timeout: 1400 }).catch(() => ({ stdout: '' }));
      for (const line of stdout.split('\n')) {
        if (!line.startsWith('=')) continue;
        const cols = line.split(';');
        const svcType = cols[4] || '';
        if (!/(_googlecast|_airplay|_display|_wfd)/i.test(svcType)) continue;
        discoveredDisplays.push({
          name: cols[3] || 'Smart Display',
          protocol: svcType.includes('airplay') ? 'AirPlay' : svcType.includes('googlecast') ? 'Cast' : 'Smart View',
          address: cols[7] || undefined,
        });
      }
    }
  } catch {
    // Best-effort OS probe
  }

  return {
    ok: true,
    platform: plat,
    receiverName: hostName,
    receiverAvailable,
    receiverMode,
    discoveredDisplays: discoveredDisplays.slice(0, 8),
  };
}

async function launchSmartViewTarget(target: string, serial?: string) {
  const plat = process.platform;
  if (target === 'phone_smartview' && serial && SERIAL_RE.test(serial)) {
    try {
      await execFileAsync('adb', ['-s', serial, 'shell', 'am', 'start', '-n', 'com.samsung.android.smartmirroring/.CastingSettingsActivity'], { timeout: 3000 });
      return { ok: true, launched: 'samsung-smartview' };
    } catch {
      try {
        await execFileAsync('adb', ['-s', serial, 'shell', 'am', 'start', '-a', 'android.settings.CAST_SETTINGS'], { timeout: 3000 });
        return { ok: true, launched: 'android-cast' };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Unable to open Smart View on phone' };
      }
    }
  }

  try {
    if (plat === 'win32') {
      await execFileAsync('explorer.exe', ['ms-projection:'], { timeout: 2500 });
      return { ok: true, launched: 'windows-wireless-display', message: 'Opened Windows Wireless Display receiver — tap this PC name in your phone Smart View.' };
    }
    if (plat === 'darwin') {
      await execFileAsync('open', ['x-apple.systempreferences:com.apple.AirDrop-Handoff-Settings.extension'], { timeout: 2500 });
      return { ok: true, launched: 'macos-airplay-receiver', message: 'Opened macOS AirPlay Receiver settings — tap Screen Mirroring on your phone.' };
    }
    if (plat === 'linux') {
      const hasNd = await checkBinary('gnome-network-displays', ['--help']);
      if (hasNd) {
        spawn('gnome-network-displays', [], { detached: true, stdio: 'ignore' }).unref();
        return { ok: true, launched: 'linux-network-displays', message: 'Launched GNOME Network Displays.' };
      }
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Unable to open OS Smart View receiver' };
  }

  return {
    ok: true,
    launched: 'localdesk-smartview-bridge',
    message: 'LocalDesk Smart View bridge is ready — open Smart View / Cast on your phone or scan the QR for instant direct mirroring.',
  };
}

interface PairedBluetoothDevice {
  name: string;
  address?: string;
  connected: boolean;
  source: string;
}

function detectBluetoothNetwork(proto = 'http', port = PORT): {
  btPanActive: boolean;
  btPanUrls: string[];
  btGatewayIps: string[];
  interfaces: Array<{ name: string; ip: string }>;
} {
  const nets = os.networkInterfaces();
  const btPanUrls: string[] = [];
  const btGatewayIps: string[] = [];
  const interfaces: Array<{ name: string; ip: string }> = [];

  for (const [ifaceName, list] of Object.entries(nets)) {
    if (!list) continue;
    const lower = ifaceName.toLowerCase();
    const isBtIface =
      lower.includes('bnep') ||
      lower.includes('bluetooth') ||
      lower.startsWith('pan') ||
      lower.startsWith('bt');

    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal || info.address.startsWith('169.254.')) continue;
      const isBtSubnet =
        info.address.startsWith('192.168.44.') || info.address.startsWith('172.20.10.');
      if (!isBtIface && !isBtSubnet) continue;

      interfaces.push({ name: ifaceName, ip: info.address });
      btPanUrls.push(`${proto}://${info.address}:${port}`);

      const octets = info.address.split('.');
      if (octets.length === 4) {
        const gw = `${octets[0]}.${octets[1]}.${octets[2]}.1`;
        if (gw !== info.address && !btGatewayIps.includes(gw)) {
          btGatewayIps.push(gw);
        }
      }
    }
  }

  return {
    btPanActive: interfaces.length > 0,
    btPanUrls,
    btGatewayIps,
    interfaces,
  };
}

async function listOsPairedBluetoothDevices(): Promise<PairedBluetoothDevice[]> {
  const out: PairedBluetoothDevice[] = [];
  const plat = process.platform;
  try {
    if (plat === 'linux') {
      const [allRes, connRes] = await Promise.all([
        execFileAsync('bluetoothctl', ['devices'], { timeout: 1500 }).catch(() => ({ stdout: '' })),
        execFileAsync('bluetoothctl', ['devices', 'Connected'], { timeout: 1500 }).catch(() => ({
          stdout: '',
        })),
      ]);
      const connectedAddrs = new Set<string>();
      for (const line of connRes.stdout.split('\n')) {
        const m = line.trim().match(/^Device\s+([0-9A-F:]{17})\s+(.+)$/i);
        if (m) connectedAddrs.add(m[1].toUpperCase());
      }
      for (const line of allRes.stdout.split('\n')) {
        const m = line.trim().match(/^Device\s+([0-9A-F:]{17})\s+(.+)$/i);
        if (m) {
          const addr = m[1].toUpperCase();
          out.push({
            name: m[2].trim(),
            address: addr,
            connected: connectedAddrs.has(addr),
            source: 'bluetoothctl',
          });
        }
      }
    } else if (plat === 'darwin') {
      const { stdout } = await execFileAsync('system_profiler', ['SPBluetoothDataType', '-json'], {
        timeout: 2500,
      });
      const parsed = JSON.parse(stdout) as { SPBluetoothDataType?: Array<Record<string, unknown>> };
      const root = parsed.SPBluetoothDataType?.[0];
      const connList = (root?.device_connected as Array<Record<string, Record<string, string>>>) || [];
      const notConnList =
        (root?.device_not_connected as Array<Record<string, Record<string, string>>>) || [];
      for (const entry of connList) {
        for (const [name, details] of Object.entries(entry)) {
          out.push({
            name,
            address: details?.device_address,
            connected: true,
            source: 'macos-bt',
          });
        }
      }
      for (const entry of notConnList) {
        for (const [name, details] of Object.entries(entry)) {
          out.push({
            name,
            address: details?.device_address,
            connected: false,
            source: 'macos-bt',
          });
        }
      }
    } else if (plat === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          'Get-PnpDevice -Class Bluetooth | Select-Object FriendlyName,Status | ConvertTo-Json -Compress',
        ],
        { timeout: 2500 }
      );
      const raw = JSON.parse(stdout || '[]') as
        | Array<{ FriendlyName?: string; Status?: string }>
        | { FriendlyName?: string; Status?: string };
      const list = Array.isArray(raw) ? raw : [raw];
      for (const d of list) {
        if (!d?.FriendlyName || /adapter|enumerator|radio|le generic/i.test(d.FriendlyName)) continue;
        out.push({
          name: d.FriendlyName,
          connected: d.Status === 'OK',
          source: 'windows-bt',
        });
      }
    }
  } catch {
    // Bluetooth CLI unavailable in sandbox/headless env
  }
  return out;
}

// Standalone, zero-dependency local agent for Windows, macOS, and Linux (Node 18+)
const LOCAL_BRIDGE_SCRIPT = `#!/usr/bin/env node
// LocalDesk Real-Time Android Local Bridge (Zero external dependencies - Node 18+)
// Run on Windows, macOS, or Linux:
//   node localdesk-local-bridge.mjs
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);
const PORT = 3845;
const AGENT_TOKEN = crypto.randomBytes(32).toString('hex');
const MAX_MJPEG_BUF = 8 * 1024 * 1024;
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

function timingSafeStr(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isLoopbackAddr(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isAllowedOriginHeader(origin) {
  if (!origin) return true;
  try {
    const h = new URL(origin).hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.endsWith('.run.app');
  } catch {
    return false;
  }
}

function getBearer(req) {
  const h = String(req.headers.authorization || '').trim();
  return h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : '';
}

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

function parseAdbQr(qrPayload) {
  const raw = String(qrPayload || '').trim();
  if (!raw.toUpperCase().startsWith('WIFI:')) return null;
  const fields = {};
  for (const part of raw.slice(5).split(';')) {
    if (!part) continue;
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    fields[part.slice(0, idx).trim().toUpperCase()] = part.slice(idx + 1).trim();
  }
  if ((fields.T || '').toUpperCase() !== 'ADB') return null;
  const service = (fields.S || '').trim();
  const password = (fields.P || '').trim();
  if (!/^[a-zA-Z0-9._\\-]{2,96}$/.test(service) || !/^[a-zA-Z0-9!@#$%^&*._\\-]{4,32}$/.test(password)) return null;
  return { service, password };
}

async function listMdns() {
  try {
    const { stdout } = await execFileAsync('adb', ['mdns', 'services'], { timeout: 3000 });
    const entries = [];
    for (const rawLine of stdout.split('\\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('List of')) continue;
      const parts = line.split(/\\s+/);
      if (parts.length < 3) continue;
      const [instance, serviceType, hostPort] = parts;
      const m = hostPort.match(/^(\\[?[0-9a-fA-F.:]+\\]?):(\\d{1,5})$/);
      if (!m) continue;
      entries.push({ instance, serviceType, hostPort, ip: m[1], port: m[2] });
    }
    const isIpv4 = (ip) => /^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(ip);
    return entries.sort((a, b) => Number(isIpv4(b.ip)) - Number(isIpv4(a.ip)));
  } catch { return []; }
}

async function waitMdns(pred, attempts = 8, delayMs = 450) {
  for (let i = 0; i < attempts; i++) {
    const list = await listMdns();
    const hit = list.find(pred);
    if (hit) return hit;
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
  }
  return null;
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

function detectBtNetwork(proto = 'http', port = 3000) {
  const nets = os.networkInterfaces();
  const btPanUrls = [];
  const btGatewayIps = [];
  const interfaces = [];
  for (const [ifaceName, list] of Object.entries(nets)) {
    if (!list) continue;
    const lower = ifaceName.toLowerCase();
    const isBtIface = lower.includes('bnep') || lower.includes('bluetooth') || lower.startsWith('pan') || lower.startsWith('bt');
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal || info.address.startsWith('169.254.')) continue;
      const isBtSubnet = info.address.startsWith('192.168.44.') || info.address.startsWith('172.20.10.');
      if (!isBtIface && !isBtSubnet) continue;
      interfaces.push({ name: ifaceName, ip: info.address });
      btPanUrls.push(proto + '://' + info.address + ':' + port);
      const octets = info.address.split('.');
      if (octets.length === 4) {
        const gw = octets[0] + '.' + octets[1] + '.' + octets[2] + '.1';
        if (gw !== info.address && !btGatewayIps.includes(gw)) btGatewayIps.push(gw);
      }
    }
  }
  return { btPanActive: interfaces.length > 0, btPanUrls, btGatewayIps, interfaces };
}

async function listBtDevices() {
  const out = [];
  const plat = process.platform;
  try {
    if (plat === 'linux') {
      const allRes = await execFileAsync('bluetoothctl', ['devices'], { timeout: 1500 }).catch(() => ({ stdout: '' }));
      const connRes = await execFileAsync('bluetoothctl', ['devices', 'Connected'], { timeout: 1500 }).catch(() => ({ stdout: '' }));
      const conn = new Set();
      for (const l of connRes.stdout.split('\\n')) {
        const m = l.trim().match(/^Device\\s+([0-9A-F:]{17})\\s+(.+)$/i);
        if (m) conn.add(m[1].toUpperCase());
      }
      for (const l of allRes.stdout.split('\\n')) {
        const m = l.trim().match(/^Device\\s+([0-9A-F:]{17})\\s+(.+)$/i);
        if (m) out.push({ name: m[2].trim(), address: m[1].toUpperCase(), connected: conn.has(m[1].toUpperCase()), source: 'bluetoothctl' });
      }
    } else if (plat === 'darwin') {
      const { stdout } = await execFileAsync('system_profiler', ['SPBluetoothDataType', '-json'], { timeout: 2500 });
      const parsed = JSON.parse(stdout);
      const root = parsed.SPBluetoothDataType?.[0];
      for (const entry of (root?.device_connected || [])) {
        for (const [name, d] of Object.entries(entry)) out.push({ name, address: d?.device_address, connected: true, source: 'macos-bt' });
      }
      for (const entry of (root?.device_not_connected || [])) {
        for (const [name, d] of Object.entries(entry)) out.push({ name, address: d?.device_address, connected: false, source: 'macos-bt' });
      }
    } else if (plat === 'win32') {
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', 'Get-PnpDevice -Class Bluetooth | Select-Object FriendlyName,Status | ConvertTo-Json -Compress'], { timeout: 2500 });
      const raw = JSON.parse(stdout || '[]');
      for (const d of (Array.isArray(raw) ? raw : [raw])) {
        if (!d?.FriendlyName || /adapter|enumerator|radio|le generic/i.test(d.FriendlyName)) continue;
        out.push({ name: d.FriendlyName, connected: d.Status === 'OK', source: 'windows-bt' });
      }
    }
  } catch {}
  return out;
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

async function probeSmartView() {
  const plat = process.platform;
  const hostName = os.hostname() || 'LocalDesk-PC';
  let receiverAvailable = false;
  let receiverMode = 'browser-cast';
  const discoveredDisplays = [];
  try {
    if (plat === 'win32') {
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', '(Get-WindowsCapability -Online | Where-Object Name -like "App.WirelessDisplay.Connect*").State'], { timeout: 2000 }).catch(() => ({ stdout: '' }));
      if (stdout.toLowerCase().includes('installed')) {
        receiverAvailable = true;
        receiverMode = 'miracast-windows';
      }
    } else if (plat === 'darwin') {
      receiverAvailable = true;
      receiverMode = 'airplay-macos';
    } else if (plat === 'linux') {
      const hasNd = await hasBin('gnome-network-displays', ['--help']);
      if (hasNd) {
        receiverAvailable = true;
        receiverMode = 'miracast-linux';
      }
      const { stdout } = await execFileAsync('avahi-browse', ['-atrp'], { timeout: 1400 }).catch(() => ({ stdout: '' }));
      for (const line of stdout.split('\\n')) {
        if (!line.startsWith('=')) continue;
        const cols = line.split(';');
        const svcType = cols[4] || '';
        if (!/(_googlecast|_airplay|_display|_wfd)/i.test(svcType)) continue;
        discoveredDisplays.push({
          name: cols[3] || 'Smart Display',
          protocol: svcType.includes('airplay') ? 'AirPlay' : svcType.includes('googlecast') ? 'Cast' : 'Smart View',
          address: cols[7] || undefined,
        });
      }
    }
  } catch {}
  return { ok: true, platform: plat, receiverName: hostName, receiverAvailable, receiverMode, discoveredDisplays: discoveredDisplays.slice(0, 8) };
}

const server = createServer(async (req, res) => {
  const origin = req.headers.origin;
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (origin) {
    if (!isAllowedOriginHeader(origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Origin not allowed' }));
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-LocalDesk-Control,X-File-Name,X-Adb-Serial,X-Adb-Dest');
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
    const trusted = isLoopbackAddr(req.socket?.remoteAddress) && isAllowedOriginHeader(origin);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ available: adbOk, highFps: ffmpegOk, devices, controlToken: trusted ? AGENT_TOKEN : undefined }));
    return;
  }

  if (urlObj.pathname === '/smartview-status' && req.method === 'GET') {
    const info = await probeSmartView();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(info));
    return;
  }

  if (urlObj.pathname === '/bt-status' && req.method === 'GET') {
    const net = detectBtNetwork();
    const [pairedDevices, adbDevices] = await Promise.all([listBtDevices(), listDevices()]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ...net, pairedDevices, adbDevices }));
    return;
  }

  if (!timingSafeStr(getBearer(req), AGENT_TOKEN)) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Host agent authorization required' }));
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

  if (urlObj.pathname === '/discover' && req.method === 'GET') {
    const services = await listMdns();
    const devices = await listDevices();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      pairingServices: services.filter((s) => s.serviceType.includes('pairing')),
      connectServices: services.filter((s) => s.serviceType.includes('connect')),
      devices,
    }));
    return;
  }

  if (urlObj.pathname === '/auto-connect' && req.method === 'POST') {
    let devices = await listDevices();
    const ready = devices.find((d) => d.state === 'device');
    if (ready) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, connectedAddress: ready.serial, devices }));
      return;
    }
    const services = await listMdns();
    const connects = services.filter((s) => s.serviceType.includes('connect'));
    for (const svc of connects) {
      try {
        await execFileAsync('adb', ['connect', svc.hostPort], { timeout: 6000 });
        devices = await listDevices();
        const found = devices.find((d) => d.state === 'device');
        if (found) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, connectedAddress: found.serial, devices }));
          return;
        }
      } catch {}
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: false,
      devices,
      error: 'No paired phone detected over Wi-Fi yet. Scan your phone Wireless Debugging QR code once.',
    }));
    return;
  }

  if (urlObj.pathname === '/qr-pair' && req.method === 'POST') {
    const { qrPayload } = JSON.parse((await readBody()).toString() || '{}');
    const parsed = parseAdbQr(qrPayload || '');
    if (!parsed) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Not a valid Android Wireless Debugging QR code.' }));
      return;
    }
    const pairingSvc =
      (await waitMdns((s) => s.serviceType.includes('pairing') && s.instance === parsed.service, 6, 400)) ||
      (await waitMdns((s) => s.serviceType.includes('pairing'), 2, 300));
    if (!pairingSvc) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Could not find phone on same Wi-Fi. Keep the QR screen open on your phone and try again.' }));
      return;
    }
    try {
      await execFileAsync('adb', ['pair', pairingSvc.hostPort, parsed.password], { timeout: 10000 });
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message || 'ADB QR pairing failed' }));
      return;
    }
    const connectSvc =
      (await waitMdns((s) => s.serviceType.includes('connect') && s.ip === pairingSvc.ip, 8, 450)) ||
      (await waitMdns((s) => s.serviceType.includes('connect'), 2, 300));
    if (connectSvc) {
      try { await execFileAsync('adb', ['connect', connectSvc.hostPort], { timeout: 8000 }); } catch {}
    }
    const devices = await listDevices();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: devices.some((d) => d.state === 'device'),
      pairedAddress: pairingSvc.hostPort,
      connectedAddress: connectSvc?.hostPort,
      devices,
      error: devices.some((d) => d.state === 'device') ? undefined : 'Paired successfully! Tap Auto-Connect once Wireless Debugging finishes starting.',
    }));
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
    const tmpPath = path.join(os.tmpdir(), 'localdesk_pull_' + Date.now() + '_' + baseName.replace(/[^a-zA-Z0-9._-]/g, '_'));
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
    const tmpPath = path.join(os.tmpdir(), 'localdesk_' + Date.now() + '_' + safeName);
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

  if (urlObj.pathname === '/bt-status' && req.method === 'GET') {
    const net = detectBtNetwork();
    const [pairedDevices, adbDevices] = await Promise.all([listBtDevices(), listDevices()]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ...net, pairedDevices, adbDevices }));
    return;
  }

  if (urlObj.pathname === '/bt-connect' && req.method === 'POST') {
    const net = detectBtNetwork();
    const pairedDevices = await listBtDevices();
    let adbDevices = await listDevices();
    let ready = adbDevices.find((d) => d.state === 'device');
    if (!ready && net.btGatewayIps.length > 0) {
      for (const gw of net.btGatewayIps) {
        try {
          await execFileAsync('adb', ['connect', gw + ':5555'], { timeout: 4500 });
          adbDevices = await listDevices();
          ready = adbDevices.find((d) => d.state === 'device');
          if (ready) break;
        } catch {}
      }
    }
    if (!ready) {
      const services = await listMdns();
      for (const svc of services.filter((s) => s.serviceType.includes('connect'))) {
        try {
          await execFileAsync('adb', ['connect', svc.hostPort], { timeout: 4500 });
          adbDevices = await listDevices();
          ready = adbDevices.find((d) => d.state === 'device');
          if (ready) break;
        } catch {}
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: Boolean(ready) || net.btPanActive || pairedDevices.some((d) => d.connected),
      ...net,
      pairedDevices,
      devices: adbDevices,
      connectedAddress: ready?.serial,
      message: ready
        ? 'Connected via Bluetooth & ready to mirror ' + (ready.model || ready.serial)
        : net.btPanActive
        ? 'Bluetooth link active! Scan QR or turn on Wireless Debugging over Bluetooth PAN to stream full screen.'
        : 'Pair your phone over Bluetooth & enable Bluetooth Tethering on your phone, then tap Connect via Bluetooth.',
    }));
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
      bluetooth: 'android.settings.BLUETOOTH_SETTINGS',
      tether: 'android.settings.TETHER_SETTINGS',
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

  if (urlObj.pathname === '/desktop-input' && req.method === 'POST') {
    const p = JSON.parse((await readBody()).toString('utf8') || '{}');
    const nx = Math.max(0, Math.min(1, Number(p.x ?? 0.5) || 0.5));
    const ny = Math.max(0, Math.min(1, Number(p.y ?? 0.5) || 0.5));
    const dx = Math.max(-400, Math.min(400, Math.round(Number(p.dx ?? 0) || 0)));
    const dy = Math.max(-400, Math.min(400, Math.round(Number(p.dy ?? 0) || 0)));
    try {
      if (process.platform === 'linux') {
        const xMap = { enter: 'Return', backspace: 'BackSpace', escape: 'Escape', tab: 'Tab', space: 'space', arrow_left: 'Left', arrow_right: 'Right', arrow_up: 'Up', arrow_down: 'Down', media_play_pause: 'XF86AudioPlay', media_next: 'XF86AudioNext', media_prev: 'XF86AudioPrev', vol_up: 'XF86AudioRaiseVolume', vol_down: 'XF86AudioLowerVolume', vol_mute: 'XF86AudioMute' };
        if (p.action === 'move' || p.action === 'click') {
          if (p.x !== undefined || p.y !== undefined) {
            const { stdout } = await execFileAsync('xdotool', ['getdisplaygeometry'], { timeout: 1200 });
            const [sw, sh] = stdout.trim().split(/\\s+/).map((n) => parseInt(n, 10) || 1920);
            await execFileAsync('xdotool', ['mousemove', String(Math.round(nx * sw)), String(Math.round(ny * sh))], { timeout: 1200 });
          }
          if (p.action === 'click') await execFileAsync('xdotool', ['click', p.button === 'right' ? '3' : '1'], { timeout: 1200 });
        } else if (p.action === 'delta_move') {
          await execFileAsync('xdotool', ['mousemove_relative', '--', String(dx), String(dy)], { timeout: 1200 });
        } else if (p.action === 'key' && xMap[p.key]) {
          await execFileAsync('xdotool', ['key', xMap[p.key]], { timeout: 1200 });
        } else if (p.action === 'text' && typeof p.text === 'string') {
          const clean = p.text.replace(/[\\r\\n\\0]/g, '').slice(0, 80);
          if (clean) await execFileAsync('xdotool', ['type', '--clearmodifiers', clean], { timeout: 1500 });
        }
      } else if (process.platform === 'win32') {
        let ps = '';
        if (p.action === 'move' || p.action === 'click') {
          const ax = Math.round(nx * 65535), ay = Math.round(ny * 65535);
          ps = 'Add-Type -MemberDefinition \\'[DllImport("user32.dll")] public static extern void mouse_event(int f,int x,int y,int d,int e);\\' -Name U -Namespace W; $fx=[W.U]; $fx::mouse_event(0x8001,' + ax + ',' + ay + ',0,0);' +
            (p.action === 'click' ? (p.button === 'right' ? '$fx::mouse_event(0x0008,0,0,0,0); $fx::mouse_event(0x0010,0,0,0,0);' : '$fx::mouse_event(0x0002,0,0,0,0); $fx::mouse_event(0x0004,0,0,0,0);') : '');
        } else if (p.action === 'delta_move') {
          ps = 'Add-Type -MemberDefinition \\'[DllImport("user32.dll")] public static extern void mouse_event(int f,int x,int y,int d,int e);\\' -Name U -Namespace W; [W.U]::mouse_event(0x0001,' + dx + ',' + dy + ',0,0);';
        } else if (p.action === 'key' && p.key) {
          const vkMap = { media_play_pause: 0xB3, media_next: 0xB0, media_prev: 0xB1, vol_up: 0xAF, vol_down: 0xAE, vol_mute: 0xAD };
          const skMap = { enter: '{ENTER}', backspace: '{BS}', escape: '{ESC}', tab: '{TAB}', space: ' ', arrow_left: '{LEFT}', arrow_right: '{RIGHT}', arrow_up: '{UP}', arrow_down: '{DOWN}' };
          if (vkMap[p.key]) ps = 'Add-Type -MemberDefinition \\'[DllImport("user32.dll")] public static extern void keybd_event(byte v,byte s,int f,int e);\\' -Name K -Namespace W; [W.K]::keybd_event(' + vkMap[p.key] + ',0,0,0); [W.K]::keybd_event(' + vkMap[p.key] + ',0,2,0);';
          else if (skMap[p.key]) ps = 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait(\\'' + skMap[p.key] + '\\');';
        } else if (p.action === 'text' && typeof p.text === 'string') {
          const b64 = Buffer.from(p.text.replace(/[\\r\\n\\0]/g, '').slice(0, 80), 'utf8').toString('base64');
          ps = 'Add-Type -AssemblyName System.Windows.Forms; $t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(\\'' + b64 + '\\')); $esc=[Text.RegularExpressions.Regex]::Replace($t,\\'([+^%~(){}\\\\[\\\\]])\\',\\'{$1}\\'); [System.Windows.Forms.SendKeys]::SendWait($esc);';
        }
        if (ps) await execFileAsync('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { timeout: 2000 });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
    return;
  }

  if (urlObj.pathname === '/smartview-launch' && req.method === 'POST') {
    const body = JSON.parse((await readBody()).toString('utf8') || '{}');
    const target = String(body.target || 'receiver');
    const serial = typeof body.serial === 'string' ? body.serial : '';
    if (target === 'phone_smartview' && serial && SERIAL_RE.test(serial)) {
      try {
        await execFileAsync('adb', ['-s', serial, 'shell', 'am', 'start', '-n', 'com.samsung.android.smartmirroring/.CastingSettingsActivity'], { timeout: 3000 });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, launched: 'samsung-smartview' }));
        return;
      } catch {
        try {
          await execFileAsync('adb', ['-s', serial, 'shell', 'am', 'start', '-a', 'android.settings.CAST_SETTINGS'], { timeout: 3000 });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, launched: 'android-cast' }));
          return;
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: e.message }));
          return;
        }
      }
    }
    try {
      if (process.platform === 'win32') {
        await execFileAsync('explorer.exe', ['ms-projection:'], { timeout: 2500 });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, launched: 'windows-wireless-display', message: 'Opened Windows Wireless Display receiver — tap this PC name in your phone Smart View.' }));
        return;
      }
      if (process.platform === 'darwin') {
        await execFileAsync('open', ['x-apple.systempreferences:com.apple.AirDrop-Handoff-Settings.extension'], { timeout: 2500 });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, launched: 'macos-airplay-receiver', message: 'Opened macOS AirPlay Receiver settings — tap Screen Mirroring on your phone.' }));
        return;
      }
      if (process.platform === 'linux' && await hasBin('gnome-network-displays', ['--help'])) {
        spawn('gnome-network-displays', [], { detached: true, stdio: 'ignore' }).unref();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, launched: 'linux-network-displays', message: 'Launched GNOME Network Displays.' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, launched: 'browser-cast', message: 'Smart View receiver ready. Open Cast / Smart View on your phone.' }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
    return;
  }

  res.writeHead(404); res.end();
});

let ffmpegReady = false;
hasBin('ffmpeg', ['-version']).then((ok) => { ffmpegReady = ok; }).catch(() => {});

server.on('upgrade', (req, socket) => {
  if (!isAllowedOriginHeader(req.headers.origin) || !isLoopbackAddr(req.socket?.remoteAddress)) {
    socket.destroy();
    return;
  }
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
  const ffmpegAvailable = ffmpegReady;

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
      if (mjpegBuf.length + chunk.length > MAX_MJPEG_BUF) {
        mjpegBuf = Buffer.alloc(0);
        return;
      }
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
        if (!timingSafeStr(msg.controlToken, AGENT_TOKEN)) {
          socket.end();
          return;
        }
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
  const certPath = (process.env.LOCALDESK_TLS_CERT || '').trim();
  const keyPath = (process.env.LOCALDESK_TLS_KEY || '').trim();
  const tlsEnabled = Boolean(certPath && keyPath && fs.existsSync(certPath) && fs.existsSync(keyPath));

  app.use((req, res, next) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Permissions-Policy',
      'camera=(self), microphone=(self), display-capture=(self), usb=(self)'
    );
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self' ws: wss: http://127.0.0.1:3845 ws://127.0.0.1:3845 https:; font-src 'self' data:; object-src 'none'; base-uri 'self';"
    );
    const origin = req.headers.origin;
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim();
    if (origin) {
      if (!isAllowedOrigin(origin, hostHeader)) {
        res.status(403).json({ ok: false, error: 'Origin not allowed' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type,Authorization,X-LocalDesk-Control,X-Adb-Serial,X-File-Name,X-Adb-Dest'
      );
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size, tlsEnabled, timestamp: Date.now() });
  });

  app.get('/api/session-info', (req, res) => {
    const forwardedProto = req.headers['x-forwarded-proto'] as string | undefined;
    const proto = tlsEnabled ? 'https' : forwardedProto || req.protocol || 'http';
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
    const btNet = detectBluetoothNetwork(proto, PORT);
    const controlToken = isTrustedHostRequest(req) ? CONTROL_TOKEN : undefined;
    res.json({
      appUrl,
      detectedUrl,
      lanUrls,
      btPanUrls: btNet.btPanUrls,
      btPanActive: btNet.btPanActive,
      tlsEnabled,
      ...(controlToken ? { controlToken } : {}),
    });
  });

  app.get('/api/bluetooth/status', async (_req, res) => {
    const net = detectBluetoothNetwork(tlsEnabled ? 'https' : 'http', PORT);
    const [pairedDevices, adbDevices] = await Promise.all([
      listOsPairedBluetoothDevices(),
      listAdbDevices(),
    ]);
    res.json({ ok: true, ...net, pairedDevices, adbDevices });
  });

  app.post('/api/bluetooth/connect', requireControlAuth, async (_req, res) => {
    const net = detectBluetoothNetwork(tlsEnabled ? 'https' : 'http', PORT);
    const pairedDevices = await listOsPairedBluetoothDevices();
    let adbDevices = await listAdbDevices();
    let ready = adbDevices.find((d) => d.state === 'device');

    if (!ready && net.btGatewayIps.length > 0) {
      for (const gw of net.btGatewayIps) {
        try {
          await execFileAsync('adb', ['connect', `${gw}:5555`], { timeout: 4500 });
          adbDevices = await listAdbDevices();
          ready = adbDevices.find((d) => d.state === 'device');
          if (ready) break;
        } catch {
          // Try next gateway
        }
      }
    }

    if (!ready) {
      const services = await listMdnsServices();
      for (const svc of services.filter((s) => s.serviceType.includes('connect'))) {
        try {
          await execFileAsync('adb', ['connect', svc.hostPort], { timeout: 4500 });
          adbDevices = await listAdbDevices();
          ready = adbDevices.find((d) => d.state === 'device');
          if (ready) break;
        } catch {
          // Try next mDNS device
        }
      }
    }

    res.json({
      ok: Boolean(ready) || net.btPanActive || pairedDevices.some((d) => d.connected),
      ...net,
      pairedDevices,
      devices: adbDevices,
      connectedAddress: ready?.serial,
      message: ready
        ? `Connected via Bluetooth & mirroring ${ready.model || ready.serial}`
        : net.btPanActive
        ? 'Bluetooth PAN link active! Scan QR to start mirroring and sharing over Bluetooth.'
        : 'Pair your phone over Bluetooth & turn on Bluetooth Tethering on your phone, then retry.',
    });
  });

  app.get('/api/adb/status', async (req, res) => {
    const qCode = String(req.query.code || '').trim().toUpperCase();
    const qAuth = String(req.query.auth || '').trim().toLowerCase();
    const isHostAuthorized = timingSafeEqualStr(extractBearerToken(req), CONTROL_TOKEN);
    const adbBinaryAvailable = isHostAuthorized ? await checkBinary('adb', ['version']) : false;
    const highFps = adbBinaryAvailable ? await checkBinary('ffmpeg', ['-version']) : false;
    const adbDevices = adbBinaryAvailable ? await listAdbDevices() : [];
    const nativeDevices: AdbDeviceInfo[] = Array.from(nativeAndroidPhones.values())
      .filter((n) => Boolean(qCode && qAuth && n.code === qCode && timingSafeEqualStr(n.authHash, qAuth)))
      .map((n) => ({
        serial: n.serial,
        state: 'device',
        model: `${n.model} (Native E2EE)`,
        width: n.width,
        height: n.height,
      }));
    const devices = [...nativeDevices, ...adbDevices];
    const available = adbBinaryAvailable || nativeDevices.length > 0;
    res.json({ available, highFps, devices });
  });

  app.post('/api/desktop/input', requireControlAuth, async (req, res) => {
    if (req.headers['x-localdesk-control'] !== '1') {
      res.status(403).json({ ok: false, error: 'Missing local control opt-in header' });
      return;
    }
    const body = req.body as DesktopInputPayload;
    if (!body?.action) {
      res.status(400).json({ ok: false, error: 'Missing desktop input action' });
      return;
    }
    const result = await executeDesktopInput(body);
    res.status(result.ok ? 200 : 500).json(result);
  });

  app.get('/api/smartview/status', async (_req, res) => {
    const info = await probeSmartViewStatus();
    res.json(info);
  });

  app.post('/api/smartview/launch', requireControlAuth, async (req, res) => {
    const target = String(req.body?.target || 'receiver');
    const serial = typeof req.body?.serial === 'string' ? req.body.serial : undefined;
    const result = await launchSmartViewTarget(target, serial);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.get('/manifest.json', (_req, res) => {
    const manifestPath = path.resolve(__dirname, 'public', 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(manifestPath);
    } else {
      res.status(404).end();
    }
  });

  app.get('/sw.js', (_req, res) => {
    const swPath = path.resolve(__dirname, 'public', 'sw.js');
    if (fs.existsSync(swPath)) {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Service-Worker-Allowed', '/');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(swPath);
    } else {
      res.status(404).end();
    }
  });

  app.post('/api/adb/pair', requireControlAuth, async (req, res) => {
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

  app.post('/api/adb/connect', requireControlAuth, async (req, res) => {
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

  app.get('/api/adb/discover', requireControlAuth, async (_req, res) => {
    const [services, devices] = await Promise.all([listMdnsServices(), listAdbDevices()]);
    res.json({
      ok: true,
      pairingServices: services.filter((s) => s.serviceType.includes('pairing')),
      connectServices: services.filter((s) => s.serviceType.includes('connect')),
      devices,
    });
  });

  app.post('/api/adb/auto-connect', requireControlAuth, async (_req, res) => {
    let devices = await listAdbDevices();
    const ready = devices.find((d) => d.state === 'device');
    if (ready) {
      res.json({ ok: true, connectedAddress: ready.serial, devices });
      return;
    }
    const services = await listMdnsServices();
    const connects = services.filter((s) => s.serviceType.includes('connect'));
    for (const svc of connects) {
      try {
        await execFileAsync('adb', ['connect', svc.hostPort], { timeout: 6000 });
        devices = await listAdbDevices();
        const found = devices.find((d) => d.state === 'device');
        if (found) {
          res.json({ ok: true, connectedAddress: found.serial, devices });
          return;
        }
      } catch {
        // Try next discovered service
      }
    }
    res.json({
      ok: false,
      devices,
      error: 'No paired phone detected over Wi-Fi yet. Scan your phone Wireless Debugging QR code once.',
    });
  });

  app.post('/api/adb/qr-pair', requireControlAuth, async (req, res) => {
    const qrPayload = String(req.body?.qrPayload || '');
    const parsed = parseAdbQrPayload(qrPayload);
    if (!parsed) {
      res.status(400).json({
        ok: false,
        error: 'Not a valid Android Wireless Debugging QR code.',
      });
      return;
    }
    const pairingSvc =
      (await waitForMdnsService(
        (s) => s.serviceType.includes('pairing') && s.instance === parsed.service,
        6,
        400
      )) ||
      (await waitForMdnsService((s) => s.serviceType.includes('pairing'), 2, 300));

    if (!pairingSvc) {
      res.status(400).json({
        ok: false,
        error:
          'Could not find phone on the same Wi-Fi. Keep the Wireless Debugging QR screen open and try again.',
      });
      return;
    }

    try {
      await execFileAsync('adb', ['pair', pairingSvc.hostPort, parsed.password], {
        timeout: 10000,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'ADB QR pairing failed',
      });
      return;
    }

    const connectSvc =
      (await waitForMdnsService(
        (s) => s.serviceType.includes('connect') && s.ip === pairingSvc.ip,
        8,
        450
      )) ||
      (await waitForMdnsService((s) => s.serviceType.includes('connect'), 2, 300));

    if (connectSvc) {
      try {
        await execFileAsync('adb', ['connect', connectSvc.hostPort], { timeout: 8000 });
      } catch {
        // Ignore transient connect failure; check devices below
      }
    }

    const devices = await listAdbDevices();
    const ready = devices.some((d) => d.state === 'device');
    res.json({
      ok: ready,
      pairedAddress: pairingSvc.hostPort,
      connectedAddress: connectSvc?.hostPort,
      devices,
      error: ready
        ? undefined
        : 'Paired successfully! Tap Auto-Connect once Wireless Debugging finishes starting.',
    });
  });

  app.get('/api/adb/ls', requireControlAuth, async (req, res) => {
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

  app.get('/api/adb/pull', requireControlAuth, async (req, res) => {
    const serial = String(req.query.serial || '');
    const targetPath = String(req.query.path || '');
    if (!SERIAL_RE.test(serial) || !ADB_PATH_RE.test(targetPath)) {
      res.status(400).send('Invalid device serial or path.');
      return;
    }
    const baseName = path.basename(targetPath);
    const tmpPath = path.join(os.tmpdir(), `localdesk_pull_${Date.now()}_${baseName.replace(/[^a-zA-Z0-9._-]/g, '_')}`);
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

  app.post('/api/adb/push', requireControlAuth, express.raw({ type: '*/*', limit: '50mb' }), async (req, res) => {
    const serial = String(req.headers['x-adb-serial'] || '');
    const rawName = String(req.headers['x-file-name'] || 'upload.bin');
    const destDir = String(req.headers['x-adb-dest'] || '/sdcard/Download');
    const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!SERIAL_RE.test(serial) || !ADB_PATH_RE.test(destDir) || !Buffer.isBuffer(req.body)) {
      res.status(400).json({ ok: false, error: 'Invalid device serial, destination, or payload' });
      return;
    }
    const cleanDest = destDir.endsWith('/') ? destDir.slice(0, -1) : destDir;
    const tmpPath = path.join(os.tmpdir(), `localdesk_${Date.now()}_${safeName}`);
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

  app.post('/api/adb/open-settings', requireControlAuth, async (req, res) => {
    const serial = String(req.body?.serial || '');
    const target = String(req.body?.target || 'cast');
    const ACTION_MAP: Record<string, string> = {
      cast: 'android.settings.CAST_SETTINGS',
      display: 'android.settings.DISPLAY_SETTINGS',
      dev_options: 'android.settings.APPLICATION_DEVELOPMENT_SETTINGS',
      privacy: 'android.settings.PRIVACY_SETTINGS',
      apps: 'android.settings.APPLICATION_SETTINGS',
      bluetooth: 'android.settings.BLUETOOTH_SETTINGS',
      tether: 'android.settings.TETHER_SETTINGS',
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
    res.setHeader('Content-Disposition', 'attachment; filename="localdesk-local-bridge.mjs"');
    res.send(LOCAL_BRIDGE_SCRIPT);
  });

  app.get('/localdesk.html', (_req, res) => {
    const htmlPath = path.resolve(__dirname, 'public', 'localdesk.html');
    if (fs.existsSync(htmlPath)) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.sendFile(htmlPath);
    } else {
      res.status(404).send('Standalone HTML build not found');
    }
  });

  app.get('/api/export/html', (_req, res) => {
    const htmlPath = path.resolve(__dirname, 'public', 'localdesk.html');
    if (fs.existsSync(htmlPath)) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="localdesk.html"');
      res.sendFile(htmlPath);
    } else {
      res.status(404).json({ ok: false, error: 'Standalone HTML build not found' });
    }
  });

  app.get('/api/export/rust-source', (_req, res) => {
    const filesToBundle = [
      'rust-localdesk/Cargo.toml',
      'rust-localdesk/README.md',
      'rust-localdesk/src/main.rs',
      'rust-localdesk/src/ws_relay.rs',
      'rust-localdesk/src/bluetooth.rs',
      'rust-localdesk/src/adb.rs',
      'public/localdesk.html',
      'public/icon.svg',
      'public/icon-maskable.svg',
      'public/manifest.json',
      'public/sw.js',
      'public/robots.txt',
      'public/pwa-192x192.png',
      'public/pwa-512x512.png',
      'public/pwa-maskable-512x512.png',
      'public/apple-touch-icon.png',
    ];
    const lines = [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'echo "Extracting LocalDesk (Rust + Standalone HTML5) into ./localdesk-rust ... "',
      'mkdir -p localdesk-rust/rust-localdesk/src localdesk-rust/public',
      'cd localdesk-rust',
    ];
    for (const rel of filesToBundle) {
      const fullPath = path.resolve(__dirname, rel);
      if (!fs.existsSync(fullPath)) continue;
      const b64 = fs.readFileSync(fullPath).toString('base64');
      lines.push(`base64 -d <<'__LOCALDESK_B64__' > "${rel}"`);
      lines.push(b64);
      lines.push('__LOCALDESK_B64__');
    }
    lines.push('echo "Done! Run: cd localdesk-rust/rust-localdesk && cargo run --release"');
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="localdesk-rust-bundle.sh"');
    res.send(lines.join('\n') + '\n');
  });

  app.get('/api/export/android-source', (_req, res) => {
    const filesToBundle = [
      'android-localdesk/README.md',
      'android-localdesk/settings.gradle.kts',
      'android-localdesk/build.gradle.kts',
      'android-localdesk/gradle.properties',
      'android-localdesk/gradle/wrapper/gradle-wrapper.properties',
      'android-localdesk/app/build.gradle.kts',
      'android-localdesk/app/src/main/AndroidManifest.xml',
      'android-localdesk/app/src/main/res/xml/accessibility_service_config.xml',
      'android-localdesk/app/src/main/res/xml/network_security_config.xml',
      'android-localdesk/app/src/main/res/values/strings.xml',
      'android-localdesk/app/src/main/java/com/localdesk/app/CryptoHelper.kt',
      'android-localdesk/app/src/main/java/com/localdesk/app/LocalDeskNotificationService.kt',
      'android-localdesk/app/src/main/java/com/localdesk/app/RemoteTouchService.kt',
      'android-localdesk/app/src/main/java/com/localdesk/app/ScreenShareService.kt',
      'android-localdesk/app/src/main/java/com/localdesk/app/MainActivity.kt',
    ];
    const lines = [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'echo "Extracting LocalDesk Native Android Companion into ./localdesk-android ... "',
      'mkdir -p localdesk-android/android-localdesk/gradle/wrapper localdesk-android/android-localdesk/app/src/main/java/com/localdesk/app localdesk-android/android-localdesk/app/src/main/res/xml localdesk-android/android-localdesk/app/src/main/res/values',
      'cd localdesk-android',
    ];
    for (const rel of filesToBundle) {
      const fullPath = path.resolve(__dirname, rel);
      if (!fs.existsSync(fullPath)) continue;
      const b64 = fs.readFileSync(fullPath).toString('base64');
      lines.push(`base64 -d <<'__LOCALDESK_ANDROID_B64__' > "${rel}"`);
      lines.push(b64);
      lines.push('__LOCALDESK_ANDROID_B64__');
    }
    lines.push('echo "Done! Open ./localdesk-android/android-localdesk in Android Studio to build & install."');
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="localdesk-android-bundle.sh"');
    res.send(lines.join('\n') + '\n');
  });

  const server: http.Server | https.Server = tlsEnabled
    ? https.createServer(
        {
          cert: fs.readFileSync(certPath),
          key: fs.readFileSync(keyPath),
        },
        app
      )
    : http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const adbWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim();
    if (!isAllowedOrigin(req.headers.origin, hostHeader)) {
      socket.destroy();
      return;
    }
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

  const adbFfmpegAvailable = await checkBinary('ffmpeg', ['-version']);

  adbWss.on('connection', (ws, req) => {
    const reqUrl = new URL(req.url || '/ws-adb', 'http://localhost');
    if (reqUrl.searchParams.get('role') === 'android') {
      const rawCode = (reqUrl.searchParams.get('code') || 'LOCALDESK')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9._:-]/g, '')
        .slice(0, 24) || 'LOCALDESK';
      const authHash = (reqUrl.searchParams.get('auth') || '').trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(authHash)) {
        ws.close(1008, 'Missing valid auth hash');
        return;
      }
      const serial = `native:${rawCode}`;
      const model = (reqUrl.searchParams.get('model') || 'Android').slice(0, 48);
      const width = Math.max(360, Math.min(4096, parseInt(reqUrl.searchParams.get('w') || '1080', 10) || 1080));
      const height = Math.max(480, Math.min(4096, parseInt(reqUrl.searchParams.get('h') || '2400', 10) || 2400));

      const client: NativeAndroidClient = {
        serial,
        code: rawCode,
        authHash,
        model,
        width,
        height,
        ws,
        viewerWs: null,
      };
      nativeAndroidPhones.set(serial, client);

      ws.on('message', (data, isBinary) => {
        if (isBinary && client.viewerWs && client.viewerWs.readyState === WebSocket.OPEN) {
          client.viewerWs.send(data);
        }
      });

      ws.on('close', () => {
        const cur = nativeAndroidPhones.get(serial);
        if (cur?.ws === ws) {
          nativeAndroidPhones.delete(serial);
        }
      });
      return;
    }

    let activeSerial: string | null = null;
    let activeNativePhone: NativeAndroidClient | null = null;
    let streaming = false;
    let capturing = false;
    let currentQuality: unknown = 'balanced';
    let shellProc: ChildProcess | null = null;
    let recProc: ChildProcess | null = null;
    let ffProc: ChildProcess | null = null;
    const ffmpegAvailable = adbFfmpegAvailable;

    const cleanup = () => {
      streaming = false;
      if (activeNativePhone && activeNativePhone.viewerWs === ws) {
        activeNativePhone.viewerWs = null;
      }
      activeNativePhone = null;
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
        if (mjpegBuf.length + chunk.length > MAX_MJPEG_BUF) {
          mjpegBuf = Buffer.alloc(0);
          return;
        }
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

    ws.on('message', (raw, isBinary) => {
      try {
        if (isBinary) {
          if (activeNativePhone && activeNativePhone.ws.readyState === WebSocket.OPEN) {
            activeNativePhone.ws.send(raw);
          }
          return;
        }
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        const type = String(msg.type || '');
        if (type === 'start' && typeof msg.serial === 'string' && SERIAL_RE.test(msg.serial)) {
          cleanup();
          activeSerial = msg.serial;
          currentQuality = msg.quality || 'balanced';
          if (activeSerial.startsWith('native:')) {
            const nativeClient = nativeAndroidPhones.get(activeSerial);
            const suppliedAuth = String(msg.auth || '').trim().toLowerCase();
            if (
              !nativeClient ||
              nativeClient.ws.readyState !== WebSocket.OPEN ||
              !timingSafeEqualStr(suppliedAuth, nativeClient.authHash)
            ) {
              activeSerial = null;
              ws.close(1008, 'Unauthorized native stream');
              return;
            }
            streaming = true;
            activeNativePhone = nativeClient;
            nativeClient.viewerWs = ws;
            return;
          }
          const suppliedCtrl = typeof msg.controlToken === 'string' ? msg.controlToken.trim() : '';
          if (!timingSafeEqualStr(suppliedCtrl, CONTROL_TOKEN)) {
            activeSerial = null;
            ws.close(1008, 'Unauthorized host ADB stream');
            return;
          }
          streaming = true;
          startPersistentShell(activeSerial);
          if (!startHighFpsStream(activeSerial, currentQuality)) {
            pumpScreencapFallback();
          }
        } else if (type === 'stop') {
          cleanup();
        } else if (activeNativePhone) {
          // Reject unencrypted JSON control commands for native E2EE phones
          return;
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

  wss.on('connection', (ws, req) => {
    let currentClient: ConnectedClient | null = null;
    const clientIp = String(
      req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown'
    )
      .split(',')[0]
      .trim();

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        const type = msg.type as string;

        if (type === 'ping') {
          safeSend(ws, { type: 'pong', clientTime: msg.clientTime, serverTime: Date.now() });
          return;
        }

        if (type === 'room:join') {
          const now = Date.now();
          const attempts = (wsJoinAttempts.get(clientIp) || []).filter(
            (ts) => now - ts < WS_JOIN_WINDOW_MS
          );
          if (attempts.length >= WS_JOIN_MAX_ATTEMPTS) {
            wsJoinAttempts.set(clientIp, attempts);
            safeSend(ws, {
              type: 'room:rate_limited',
              message: 'Too many pairing attempts. Please wait a minute and try again.',
            });
            return;
          }
          attempts.push(now);
          wsJoinAttempts.set(clientIp, attempts);

          const roomCode = String(msg.roomCode || '').trim().toUpperCase().slice(0, 16);
          const meta = msg.meta as PeerMetadata | undefined;
          const authProof = String(msg.authProof || '').trim().toLowerCase();
          if (!roomCode || !meta?.peerId || !meta?.role) {
            safeSend(ws, { type: 'error', message: 'Invalid room join payload' });
            return;
          }
          if (!/^[a-f0-9]{64}$/.test(authProof)) {
            safeSend(ws, {
              type: 'room:unauthorized',
              roomCode,
              message: 'Missing or invalid pairing passkey proof.',
            });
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
              if (oldRoom.size === 0) {
                rooms.delete(currentClient.roomCode);
                roomAuthHashes.delete(currentClient.roomCode);
              }
            }
          }

          let room = rooms.get(roomCode);
          if (!room) {
            room = new Map();
            rooms.set(roomCode, room);
          }

          if (room.size === 0) {
            roomAuthHashes.set(roomCode, authProof);
          } else {
            const expectedAuth = roomAuthHashes.get(roomCode);
            if (!expectedAuth || !timingSafeEqualStr(authProof, expectedAuth)) {
              safeSend(ws, {
                type: 'room:unauthorized',
                roomCode,
                message: 'Pairing passkey mismatch. Re-scan QR or enter matching passkey.',
              });
              return;
            }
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
            if (room.size === 0) {
              rooms.delete(currentClient.roomCode);
              roomAuthHashes.delete(currentClient.roomCode);
            }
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
        roomAuthHashes.delete(currentClient.roomCode);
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
    const scheme = tlsEnabled ? 'https' : 'http';
    console.log(`LocalDesk bridge listening on ${scheme}://0.0.0.0:${PORT}`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`LocalDesk received ${signal}, closing connections...`);
    const forceExitTimer = setTimeout(() => process.exit(0), 5000);
    forceExitTimer.unref();

    for (const wsClient of wss.clients) {
      try {
        wsClient.close(1001, 'Server restarting');
      } catch {
        // Ignore already-closed sockets
      }
    }
    for (const wsClient of adbWss.clients) {
      try {
        wsClient.close(1001, 'Server restarting');
      } catch {
        // Ignore already-closed sockets
      }
    }
    wss.close(() => {
      adbWss.close(() => {
        server.close(() => {
          clearTimeout(forceExitTimer);
          process.exit(0);
        });
      });
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start LocalDesk server:', err);
  process.exit(1);
});
