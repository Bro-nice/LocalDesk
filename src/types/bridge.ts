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
  seq?: number;
  aad?: string;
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
      kind: 'privacy:purge_ack';
      targetType: 'file' | 'clipboard' | 'notification' | 'all';
      targetId?: string;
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
      kind: 'adb:auto_mirror';
    }
  | {
      kind: 'adb:remote_status';
      ok: boolean;
      message: string;
    }
  | {
      kind: 'bluetooth:mirror_request';
      deviceName?: string;
    }
  | {
      kind: 'bluetooth:status';
      connected: boolean;
      deviceName?: string;
    }
  | {
      kind: 'clipboard:image';
      id: string;
      imageDataUrl: string;
      mimeType: string;
      caption?: string;
      sourceDevice: string;
      timestamp: number;
    }
  | {
      kind: 'desktop:input';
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
  | {
      kind: 'smartview:connect_request';
      deviceName?: string;
      mode?: 'receiver' | 'mirror';
    }
  | {
      kind: 'smartview:status';
      ready: boolean;
      platform: string;
      receiverName?: string;
    }
  | {
      kind: 'whiteboard:stroke';
      stroke: WhiteboardStroke;
    }
  | {
      kind: 'whiteboard:clear';
    }
  | {
      kind: 'device:ring';
      active: boolean;
      sourceDevice: string;
    }
  | {
      kind: 'device:open_url';
      url: string;
      sourceDevice: string;
    }
  | {
      kind: 'stream:frame';
      dataBase64: string;
      width: number;
      height: number;
    }
  | {
      kind: 'game:select';
      gameId: ArcadeGameId;
    }
  | {
      kind: 'game:input';
      gameId: ArcadeGameId;
      action: ArcadeInputAction;
      value?: number; // normalized 0..1 for touch paddle slider
      seq: number;
    }
  | {
      kind: 'game:state';
      state: ArcadeStateSnapshot;
    };

export type ArcadeGameId =
  | 'snake'
  | 'pong'
  | 'breakout'
  | 'tetris'
  | 'flappy'
  | 'shooter'
  | 'slide2048'
  | 'memory';
export type ArcadePlayStatus = 'title' | 'playing' | 'paused' | 'gameover';
export type ArcadeInputAction =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'rotate'
  | 'drop'
  | 'action'
  | 'pause'
  | 'start'
  | 'restart'
  | 'axis';

export interface ArcadeGameInput {
  gameId: ArcadeGameId;
  action: ArcadeInputAction;
  value?: number;
  seq: number;
}

export interface ArcadeStateSnapshot {
  gameId: ArcadeGameId;
  status: ArcadePlayStatus;
  score: number;
  highScore: number;
  level: number;
  lives?: number;
  opponentScore?: number;
  updatedAt: number;
}

export interface WhiteboardPoint {
  x: number;
  y: number;
}

export interface WhiteboardStroke {
  id: string;
  color: string;
  points: WhiteboardPoint[];
}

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
  imageDataUrl?: string;
  mimeType?: string;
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
