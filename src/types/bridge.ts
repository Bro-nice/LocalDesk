export type DeviceRole = 'desktop' | 'mobile';
export type MobilePlatform = 'android' | 'ios';
export type DesktopPlatform = 'macos' | 'windows' | 'linux';
export type NetworkProfile = 'adaptive' | 'low-latency' | 'low-bandwidth' | 'offline';
export type ConnectionStage = 'disconnected' | 'connecting' | 'waiting-peer' | 'handshaking' | 'connected' | 'reconnecting';

export interface PeerMetadata {
  peerId: string;
  role: DeviceRole;
  deviceName: string;
  platform: MobilePlatform | DesktopPlatform | 'web';
  batteryLevel?: number;
  isCharging?: boolean;
  publicKeyJwk?: JsonWebKey;
}

export interface EncryptedEnvelope {
  id: string;
  iv: string;
  ciphertext: string;
  sentAt: number;
}

export type BridgeEvent =
  | {
      kind: 'input:tap';
      x: number;
      y: number;
      button: 'left' | 'right' | 'long';
      timestamp: number;
    }
  | {
      kind: 'input:swipe';
      startX: number;
      startY: number;
      endX: number;
      endY: number;
      durationMs: number;
      gesture: 'swipe' | 'edge-back' | 'home' | 'recents' | 'control-center';
    }
  | {
      kind: 'input:scroll';
      x: number;
      y: number;
      deltaX: number;
      deltaY: number;
    }
  | {
      kind: 'input:cursor';
      x: number;
      y: number;
      visible: boolean;
    }
  | {
      kind: 'screen:sync';
      activeApp: 'home' | 'notes' | 'messages' | 'files' | 'dialer' | 'browser';
      noteDraft?: string;
      locked?: boolean;
      controlCenterOpen?: boolean;
      scrollRatio?: number;
    }
  | {
      kind: 'input:key';
      action:
        | 'home'
        | 'back'
        | 'recents'
        | 'control-center'
        | 'power'
        | 'vol-up'
        | 'vol-down'
        | 'screenshot'
        | 'rotate'
        | 'text'
        | 'backspace'
        | 'enter';
      text?: string;
    }
  | {
      kind: 'clipboard:sync';
      id: string;
      text: string;
      sourceDevice: string;
      timestamp: number;
    }
  | {
      kind: 'file:meta';
      transferId: string;
      name: string;
      size: number;
      mimeType: string;
      totalChunks: number;
      sha256: string;
      senderRole: DeviceRole;
    }
  | {
      kind: 'file:chunk';
      transferId: string;
      index: number;
      dataBase64: string;
    }
  | {
      kind: 'file:complete';
      transferId: string;
    }
  | {
      kind: 'notification:push';
      id: string;
      app: string;
      sender: string;
      message: string;
      timestamp: number;
      canReply: boolean;
    }
  | {
      kind: 'notification:reply';
      notificationId: string;
      replyText: string;
    }
  | {
      kind: 'notification:dismiss';
      notificationId: string;
    }
  | {
      kind: 'call:state';
      callId: string;
      status: 'ringing' | 'active' | 'ended';
      callerName: string;
      callerNumber: string;
      direction: 'incoming' | 'outgoing';
    }
  | {
      kind: 'call:action';
      callId: string;
      action: 'answer' | 'decline' | 'decline_sms' | 'hangup' | 'mute' | 'speaker' | 'dtmf' | 'dial';
      smsText?: string;
      digit?: string;
      number?: string;
      muted?: boolean;
      speakerOn?: boolean;
    }
  | {
      kind: 'device:telemetry';
      batteryLevel: number;
      isCharging: boolean;
      activeApp: string;
      locked: boolean;
      orientation: 'portrait' | 'landscape';
    }
  | {
      kind: 'session:auth_request';
      passwordHash?: string;
      deviceName: string;
      platform: PeerMetadata['platform'];
    }
  | {
      kind: 'session:auth_response';
      approved: boolean;
      reason?: string;
      permissions: SessionPermissions;
    }
  | {
      kind: 'session:permissions_update';
      permissions: SessionPermissions;
    }
  | {
      kind: 'privacy:curtain';
      enabled: boolean;
    }
  | {
      kind: 'chat:message';
      id: string;
      senderName: string;
      senderRole: DeviceRole;
      text: string;
      timestamp: number;
    }
  | {
      kind: 'laser:point';
      x: number;
      y: number;
      strokeId: string;
      clear?: boolean;
    }
  | {
      kind: 'quality:set';
      quality: VideoQualityPreset;
    }
  | {
      kind: 'input:pinch';
      x: number;
      y: number;
      scaleDelta: number;
    }
  | {
      kind: 'screen:request_mirror';
      mode: 'screen' | 'camera';
    }
  | {
      kind: 'stream:state';
      active: boolean;
      source: 'screen' | 'camera' | 'laptop' | 'audio' | 'none';
    }
  | {
      kind: 'adb:remote_pair';
      pairAddress?: string;
      pairCode?: string;
      connectAddress: string;
    }
  | {
      kind: 'adb:remote_status';
      ok: boolean;
      message: string;
    };

export interface ConnectionNotice {
  id: string;
  status: 'connected' | 'disconnected';
  deviceName: string;
  platform: string;
  timestamp: number;
}

export type VideoQualityPreset = 'auto' | 'high' | 'balanced' | 'fast';

export interface SessionPermissions {
  allowControl: boolean;
  allowClipboard: boolean;
  allowFileTransfer: boolean;
  allowAudio: boolean;
  viewOnly: boolean;
}

export interface SavedDevice {
  roomCode: string;
  deviceName: string;
  platform: PeerMetadata['platform'];
  fingerprint?: string;
  lastConnectedAt: number;
  hasUnattendedAuth?: boolean;
}

export interface ChatMessage {
  id: string;
  senderRole: DeviceRole;
  senderName: string;
  text: string;
  timestamp: number;
}

export interface LaserPoint {
  id: string;
  x: number;
  y: number;
  strokeId: string;
  createdAt: number;
}

export interface ConnectionStats {
  bitrateKbps: number;
  fps: number;
  packetLossPct: number;
}

export interface AdbFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

export interface ClipboardItem {
  id: string;
  text: string;
  sourceDevice: string;
  direction: 'inbound' | 'outbound';
  timestamp: number;
  encrypted: boolean;
}

export interface FileTransferItem {
  transferId: string;
  name: string;
  size: number;
  mimeType: string;
  direction: 'inbound' | 'outbound';
  status: 'queued-offline' | 'transferring' | 'completed' | 'verified' | 'error';
  progress: number; // 0..100
  speedBytesPerSec: number;
  sha256: string;
  timestamp: number;
  blobUrl?: string;
  bytesData?: ArrayBuffer;
}

export interface NotificationItem {
  id: string;
  app: string;
  sender: string;
  message: string;
  timestamp: number;
  canReply: boolean;
  repliedText?: string;
}

export interface ActiveCall {
  callId: string;
  status: 'ringing' | 'active' | 'ended';
  callerName: string;
  callerNumber: string;
  direction: 'incoming' | 'outgoing';
  startedAt?: number;
  muted: boolean;
  speakerOn: boolean;
  audioRoutedToLaptop: boolean;
}

export interface GestureFeedback {
  id: string;
  kind: 'tap' | 'long' | 'swipe' | 'scroll' | 'drop';
  x: number;
  y: number;
  endX?: number;
  endY?: number;
  label?: string;
  createdAt: number;
}
