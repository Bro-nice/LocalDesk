import { useCallback, useEffect, useRef, useState } from 'react';
import {
  arrayBufferToBase64,
  base64ToUint8Array,
  computeSessionFingerprint,
  deriveSharedAesKey,
  decryptBinaryFileFrame,
  encryptBinaryFileFrame,
  encryptJsonPayload,
  decryptJsonPayload,
  generateSessionKeyPair,
  sha256Hex,
} from './crypto';
import {
  clearClipboardHistory as clearClipboardHistoryStore,
  clearFilesVault,
  clearNotifications as clearNotificationsStore,
  clearSavedDevices as clearSavedDevicesStore,
  deleteClipboardItem as deleteClipboardRecord,
  deleteFileRecord,
  deleteNotificationRecord,
  deleteQueuedPacketsMatching,
  deleteSavedDevice,
  enqueueOfflinePacket,
  getQueuedPackets,
  loadClipboardHistory,
  loadFilesVault,
  loadNotifications,
  loadSavedDevices,
  purgeAllStoredData,
  removeQueuedPacket,
  saveClipboardItem,
  saveDeviceRecord,
  saveFileRecord,
  saveNotificationRecord,
} from './offlineDb';
import { playSubtleChime } from './audio';
import {
  clearDeviceNotificationByTag,
  DeviceNotificationPermission,
  ensureDeviceNotificationPermission,
  getDeviceNotificationPermission,
  showDeviceNotification,
} from './deviceNotifications';
import {
  ActiveCall,
  BridgeEvent,
  ChatMessage,
  ClipboardItem,
  ConnectionNotice,
  ConnectionStage,
  ConnectionStats,
  DeviceRole,
  EncryptedEnvelope,
  FileTransferItem,
  LaserPoint,
  NetworkProfile,
  NotificationItem,
  PeerMetadata,
  SavedDevice,
  SessionPermissions,
  VideoQualityPreset,
} from '../types/bridge';

interface UseBridgeClientOptions {
  role: DeviceRole;
  roomCode: string;
  deviceName: string;
  platform: PeerMetadata['platform'];
  unattendedPasswordHash?: string;
  requireApproval?: boolean;
  connectPasswordHash?: string;
  externalSharingLabel?: string | null;
  onRemoteEvent?: (event: BridgeEvent) => void;
}

interface IncomingFileBuffer {
  meta: Extract<BridgeEvent, { kind: 'file:meta' }>;
  chunks: (Uint8Array | undefined)[];
  receivedCount: number;
  startedAt: number;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

const DEFAULT_PERMISSIONS: SessionPermissions = {
  allowControl: true,
  allowClipboard: true,
  allowFileTransfer: true,
  allowAudio: true,
  viewOnly: false,
};

export function useBridgeClient({
  role,
  roomCode,
  deviceName,
  platform,
  unattendedPasswordHash,
  requireApproval = false,
  connectPasswordHash,
  externalSharingLabel = null,
  onRemoteEvent,
}: UseBridgeClientOptions) {
  const [stage, setStage] = useState<ConnectionStage>('connecting');
  const [transportMode, setTransportMode] = useState<'ws-relay' | 'webrtc-p2p'>('ws-relay');
  const [networkProfile, setNetworkProfile] = useState<NetworkProfile>('adaptive');
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [remotePeer, setRemotePeer] = useState<PeerMetadata | null>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [localStreamSource, setLocalStreamSource] = useState<'none' | 'screen' | 'camera' | 'laptop' | 'audio'>('none');
  const [remoteStreamSource, setRemoteStreamSource] = useState<'none' | 'screen' | 'camera' | 'laptop' | 'audio'>('none');
  const [queuedCount, setQueuedCount] = useState<number>(0);
  const [packetsEncryptedCount, setPacketsEncryptedCount] = useState<number>(0);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [strictP2P, setStrictP2P] = useState<boolean>(false);

  const [permissions, setPermissions] = useState<SessionPermissions>(DEFAULT_PERMISSIONS);
  const [authStatus, setAuthStatus] = useState<'idle' | 'pending' | 'approved' | 'rejected'>('idle');
  const [authMessage, setAuthMessage] = useState<string | null>(null);
  const [pendingAuthRequest, setPendingAuthRequest] = useState<{
    deviceName: string;
    platform: PeerMetadata['platform'];
  } | null>(null);
  const [privacyCurtain, setPrivacyCurtain] = useState<boolean>(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [laserPoints, setLaserPoints] = useState<LaserPoint[]>([]);
  const [videoQuality, setVideoQualityState] = useState<VideoQualityPreset>('auto');
  const [connectionStats, setConnectionStats] = useState<ConnectionStats | null>(null);
  const [audioSharing, setAudioSharing] = useState<boolean>(false);
  const [savedDevices, setSavedDevices] = useState<SavedDevice[]>([]);

  const [clipboardHistory, setClipboardHistory] = useState<ClipboardItem[]>([]);
  const [fileTransfers, setFileTransfers] = useState<FileTransferItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [connectionNotice, setConnectionNotice] = useState<ConnectionNotice | null>(null);
  const [notificationPermission, setNotificationPermission] = useState<DeviceNotificationPermission>(() =>
    getDeviceNotificationPermission()
  );
  const [connectNonce, setConnectNonce] = useState<number>(0);

  const peerIdRef = useRef<string>(crypto.randomUUID());
  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const manualDisconnectedRef = useRef<boolean>(false);
  const lastChunkUiUpdateRef = useRef<number>(0);
  const keyPairRef = useRef<{
    publicKey: CryptoKey;
    privateKey: CryptoKey;
    publicKeyJwk: JsonWebKey;
  } | null>(null);
  const aesKeyRef = useRef<CryptoKey | null>(null);
  const remotePeerRef = useRef<PeerMetadata | null>(null);
  const networkProfileRef = useRef<NetworkProfile>(networkProfile);
  const strictP2PRef = useRef<boolean>(strictP2P);
  const localStreamRef = useRef<MediaStream | null>(null);
  const audioTrackRef = useRef<MediaStreamTrack | null>(null);
  const permissionsRef = useRef<SessionPermissions>(permissions);
  const unattendedHashRef = useRef(unattendedPasswordHash);
  const requireApprovalRef = useRef(requireApproval);
  const connectPasswordHashRef = useRef(connectPasswordHash);
  const pendingFilesRef = useRef<Map<string, File>>(new Map());
  const incomingFilesRef = useRef<Map<string, IncomingFileBuffer>>(new Map());
  const deletedTransferIdsRef = useRef<Set<string>>(new Set());
  const deletedNotificationIdsRef = useRef<Set<string>>(new Set());
  const deletedClipboardIdsRef = useRef<Set<string>>(new Set());
  const onRemoteEventRef = useRef(onRemoteEvent);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const prevBytesStatRef = useRef<{ bytes: number; ts: number } | null>(null);
  const msgQueueRef = useRef<Promise<void>>(Promise.resolve());

  onRemoteEventRef.current = onRemoteEvent;
  networkProfileRef.current = networkProfile;
  strictP2PRef.current = strictP2P;
  localStreamRef.current = localStream;
  permissionsRef.current = permissions;
  unattendedHashRef.current = unattendedPasswordHash;
  requireApprovalRef.current = requireApproval;
  connectPasswordHashRef.current = connectPasswordHash;

  // Load persisted offline-first data on mount
  useEffect(() => {
    (async () => {
      const [clips, files, notifs, queued, devices] = await Promise.all([
        loadClipboardHistory(),
        loadFilesVault(),
        loadNotifications(),
        getQueuedPackets(),
        loadSavedDevices(),
      ]);
      setClipboardHistory(clips);
      setFileTransfers(files);
      setNotifications(notifs);
      setSavedDevices(devices);
      setQueuedCount(queued.length + pendingFilesRef.current.size);
    })();
  }, []);

  // Auto-expire laser annotation points after 1.8s
  useEffect(() => {
    if (laserPoints.length === 0) return;
    const t = window.setTimeout(() => {
      const cutoff = Date.now() - 1800;
      setLaserPoints((prev) => prev.filter((p) => p.createdAt > cutoff));
    }, 350);
    return () => window.clearTimeout(t);
  }, [laserPoints]);

  // Poll live WebRTC video stats (bitrate, fps, packet loss) when P2P is open
  useEffect(() => {
    if (transportMode !== 'webrtc-p2p') {
      setConnectionStats(null);
      prevBytesStatRef.current = null;
      return;
    }
    const timer = window.setInterval(async () => {
      const pc = pcRef.current;
      if (!pc) return;
      try {
        const stats = await pc.getStats();
        let totalBytes = 0;
        let fps = 0;
        let packetsLost = 0;
        let packetsTotal = 0;
        stats.forEach((report) => {
          if (
            (report.type === 'inbound-rtp' || report.type === 'outbound-rtp') &&
            report.kind === 'video'
          ) {
            const bytes = Number(report.bytesReceived ?? report.bytesSent ?? 0);
            totalBytes += bytes;
            if (typeof report.framesPerSecond === 'number') {
              fps = Math.round(report.framesPerSecond);
            }
            packetsLost += Number(report.packetsLost ?? 0);
            packetsTotal += Number(report.packetsReceived ?? report.packetsSent ?? 0);
          }
        });
        const now = Date.now();
        let bitrateKbps = 0;
        if (prevBytesStatRef.current && totalBytes >= prevBytesStatRef.current.bytes) {
          const dtSec = Math.max(0.5, (now - prevBytesStatRef.current.ts) / 1000);
          bitrateKbps = Math.round(((totalBytes - prevBytesStatRef.current.bytes) * 8) / (dtSec * 1000));
        }
        prevBytesStatRef.current = { bytes: totalBytes, ts: now };
        const lossDenom = packetsTotal + packetsLost;
        const packetLossPct = lossDenom > 0 ? Number(((packetsLost / lossDenom) * 100).toFixed(1)) : 0;
        setConnectionStats({ bitrateKbps, fps, packetLossPct });
      } catch {
        // Ignore transient getStats error
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [transportMode]);

  const handleDecryptedEvent = useCallback(
    async (event: BridgeEvent) => {
      // Gate remote control inputs when viewOnly or allowControl=false
      if (
        event.kind.startsWith('input:') &&
        (permissionsRef.current.viewOnly || !permissionsRef.current.allowControl)
      ) {
        return;
      }

      onRemoteEventRef.current?.(event);

      switch (event.kind) {
        case 'session:auth_request': {
          const expectedHash = unattendedHashRef.current;
          const sendAuthReply = async (approved: boolean, reason?: string) => {
            const perms = permissionsRef.current;
            const aesKey = aesKeyRef.current;
            if (!aesKey) return;
            const reply: BridgeEvent = {
              kind: 'session:auth_response',
              approved,
              reason,
              permissions: perms,
            };
            const env = await encryptJsonPayload(aesKey, reply);
            if (dcRef.current?.readyState === 'open') {
              dcRef.current.send(JSON.stringify({ type: 'e2ee:envelope', envelope: env }));
            } else if (wsRef.current?.readyState === WebSocket.OPEN) {
              wsRef.current.send(
                JSON.stringify({
                  type: 'e2ee:envelope',
                  targetPeerId: remotePeerRef.current?.peerId,
                  envelope: env,
                })
              );
            }
          };

          if (!expectedHash && !requireApprovalRef.current) {
            setPendingAuthRequest(null);
            setAuthStatus('approved');
            setAuthMessage(null);
            await sendAuthReply(true);
          } else if (expectedHash && event.passwordHash === expectedHash) {
            setPendingAuthRequest(null);
            setAuthStatus('approved');
            setAuthMessage(null);
            await sendAuthReply(true);
          } else {
            setPendingAuthRequest({
              deviceName: event.deviceName,
              platform: event.platform,
            });
            void showDeviceNotification('Remote Access Request', {
              body: `${event.deviceName} (${event.platform}) wants to connect to your device.`,
              tag: 'airdesk-auth',
              requireInteraction: true,
            });
          }
          break;
        }

        case 'session:auth_response': {
          setPermissions(event.permissions);
          if (event.approved) {
            setAuthStatus('approved');
            setAuthMessage(null);
          } else {
            setAuthStatus('rejected');
            setAuthMessage(event.reason || 'Remote device declined access');
          }
          break;
        }

        case 'session:permissions_update': {
          setPermissions(event.permissions);
          break;
        }

        case 'privacy:curtain': {
          setPrivacyCurtain(event.enabled);
          break;
        }

        case 'stream:state': {
          setRemoteStreamSource(event.active ? event.source : 'none');
          if (!event.active && event.source !== 'audio') {
            setRemoteStream(null);
          }
          break;
        }

        case 'chat:message': {
          const msg: ChatMessage = {
            id: event.id,
            senderRole: event.senderRole,
            senderName: event.senderName,
            text: event.text,
            timestamp: event.timestamp,
          };
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.id)) return prev;
            return [...prev, msg].slice(-60);
          });
          playSubtleChime('transfer');
          break;
        }

        case 'laser:point': {
          if (event.clear) {
            setLaserPoints([]);
          } else {
            setLaserPoints((prev) => [
              ...prev.slice(-80),
              {
                id: crypto.randomUUID(),
                x: event.x,
                y: event.y,
                strokeId: event.strokeId,
                createdAt: Date.now(),
              },
            ]);
          }
          break;
        }

        case 'quality:set': {
          setVideoQualityState(event.quality);
          break;
        }

        case 'clipboard:sync': {
          if (!permissionsRef.current.allowClipboard) return;
          if (deletedClipboardIdsRef.current.has(event.id)) return;
          const item: ClipboardItem = {
            id: event.id,
            text: event.text,
            sourceDevice: event.sourceDevice,
            direction: 'inbound',
            timestamp: event.timestamp,
            encrypted: true,
          };
          setClipboardHistory((prev) => {
            if (prev.some((c) => c.id === item.id)) return prev;
            return [item, ...prev].slice(0, 40);
          });
          await saveClipboardItem(item);
          break;
        }

        case 'notification:push': {
          if (deletedNotificationIdsRef.current.has(event.id)) return;
          const notif: NotificationItem = {
            id: event.id,
            app: event.app,
            sender: event.sender,
            message: event.message,
            timestamp: event.timestamp,
            canReply: event.canReply,
          };
          setNotifications((prev) => {
            if (prev.some((n) => n.id === notif.id)) return prev;
            return [notif, ...prev].slice(0, 50);
          });
          await saveNotificationRecord(notif);
          break;
        }

        case 'notification:reply': {
          if (deletedNotificationIdsRef.current.has(event.notificationId)) return;
          setNotifications((prev) =>
            prev.map((n) => {
              if (n.id !== event.notificationId) return n;
              const updated = { ...n, repliedText: event.replyText };
              void saveNotificationRecord(updated);
              return updated;
            })
          );
          break;
        }

        case 'notification:dismiss': {
          deletedNotificationIdsRef.current.add(event.notificationId);
          setNotifications((prev) => prev.filter((n) => n.id !== event.notificationId));
          await deleteNotificationRecord(event.notificationId);
          await deleteQueuedPacketsMatching(
            (p) => p.event.kind === 'notification:push' && p.event.id === event.notificationId
          );
          const q = await getQueuedPackets();
          setQueuedCount(q.length + pendingFilesRef.current.size);
          break;
        }

        case 'call:state': {
          if (event.status === 'ended') {
            setActiveCall(null);
            void clearDeviceNotificationByTag('airdesk-call');
          } else {
            if (event.status === 'ringing') {
              playSubtleChime('ring');
              void showDeviceNotification(`Incoming Call · ${event.callerName}`, {
                body: event.callerNumber,
                tag: 'airdesk-call',
                requireInteraction: true,
              });
            }
            setActiveCall((prev) => ({
              callId: event.callId,
              status: event.status,
              callerName: event.callerName,
              callerNumber: event.callerNumber,
              direction: event.direction,
              startedAt:
                event.status === 'active'
                  ? prev?.startedAt ?? Date.now()
                  : undefined,
              muted: prev?.muted ?? false,
              speakerOn: prev?.speakerOn ?? true,
              audioRoutedToLaptop: prev?.audioRoutedToLaptop ?? true,
            }));
          }
          break;
        }

        case 'call:action': {
          if (event.action === 'answer') {
            setActiveCall((prev) =>
              prev ? { ...prev, status: 'active', startedAt: Date.now() } : null
            );
          } else if (
            event.action === 'decline' ||
            event.action === 'decline_sms' ||
            event.action === 'hangup'
          ) {
            setActiveCall(null);
          } else if (event.action === 'mute') {
            setActiveCall((prev) =>
              prev ? { ...prev, muted: Boolean(event.muted) } : null
            );
          } else if (event.action === 'speaker') {
            setActiveCall((prev) =>
              prev ? { ...prev, speakerOn: Boolean(event.speakerOn) } : null
            );
          }
          break;
        }

        case 'file:meta': {
          if (!permissionsRef.current.allowFileTransfer) return;
          if (deletedTransferIdsRef.current.has(event.transferId)) return;
          incomingFilesRef.current.set(event.transferId, {
            meta: event,
            chunks: new Array(event.totalChunks),
            receivedCount: 0,
            startedAt: Date.now(),
          });
          const record: FileTransferItem = {
            transferId: event.transferId,
            name: event.name,
            size: event.size,
            mimeType: event.mimeType,
            direction: 'inbound',
            status: 'transferring',
            progress: 0,
            speedBytesPerSec: 0,
            sha256: event.sha256,
            timestamp: Date.now(),
          };
          setFileTransfers((prev) => [
            record,
            ...prev.filter((f) => f.transferId !== event.transferId),
          ]);
          break;
        }

        case 'file:chunk': {
          if (deletedTransferIdsRef.current.has(event.transferId)) return;
          const buf = incomingFilesRef.current.get(event.transferId);
          if (!buf) return;
          if (!buf.chunks[event.index]) {
            buf.chunks[event.index] = base64ToUint8Array(event.dataBase64);
            buf.receivedCount += 1;
          }
          const pct = Math.min(
            99,
            Math.round((buf.receivedCount / Math.max(1, buf.meta.totalChunks)) * 100)
          );
          const elapsedSec = Math.max(0.1, (Date.now() - buf.startedAt) / 1000);
          const bytesSoFar = (buf.receivedCount / Math.max(1, buf.meta.totalChunks)) * buf.meta.size;
          const speed = bytesSoFar / elapsedSec;

          setFileTransfers((prev) =>
            prev.map((f) =>
              f.transferId === event.transferId
                ? { ...f, progress: pct, speedBytesPerSec: speed }
                : f
            )
          );
          break;
        }

        case 'file:complete': {
          if (deletedTransferIdsRef.current.has(event.transferId)) {
            incomingFilesRef.current.delete(event.transferId);
            return;
          }
          const buf = incomingFilesRef.current.get(event.transferId);
          if (!buf) return;
          const totalLen = buf.chunks.reduce((acc, c) => acc + (c?.length ?? 0), 0);
          const merged = new Uint8Array(totalLen);
          let offset = 0;
          for (const chunk of buf.chunks) {
            if (chunk) {
              merged.set(chunk, offset);
              offset += chunk.length;
            }
          }
          const computedHash = await sha256Hex(merged.buffer);
          if (deletedTransferIdsRef.current.has(event.transferId)) {
            incomingFilesRef.current.delete(event.transferId);
            return;
          }
          const verified = computedHash === buf.meta.sha256;
          const blob = new Blob([merged.buffer], {
            type: buf.meta.mimeType || 'application/octet-stream',
          });
          const blobUrl = URL.createObjectURL(blob);
          const elapsedSec = Math.max(0.05, (Date.now() - buf.startedAt) / 1000);

          const completed: FileTransferItem = {
            transferId: event.transferId,
            name: buf.meta.name,
            size: buf.meta.size,
            mimeType: buf.meta.mimeType,
            direction: 'inbound',
            status: verified ? 'verified' : 'completed',
            progress: 100,
            speedBytesPerSec: buf.meta.size / elapsedSec,
            sha256: computedHash,
            timestamp: Date.now(),
            blobUrl,
            bytesData: merged.buffer,
          };

          incomingFilesRef.current.delete(event.transferId);
          if (deletedTransferIdsRef.current.has(event.transferId)) {
            URL.revokeObjectURL(blobUrl);
            return;
          }
          setFileTransfers((prev) =>
            prev.map((f) => (f.transferId === event.transferId ? completed : f))
          );
          await saveFileRecord(completed);
          playSubtleChime('transfer');
          break;
        }
      }
    },
    []
  );

  const transmitRawEnvelope = useCallback(async (envelope: EncryptedEnvelope): Promise<boolean> => {
    if (networkProfileRef.current === 'offline') {
      return false;
    }

    // Prefer direct WebRTC DataChannel when open for sub-millisecond P2P latency
    if (dcRef.current && dcRef.current.readyState === 'open') {
      try {
        dcRef.current.send(JSON.stringify({ type: 'e2ee:envelope', envelope }));
        setPacketsEncryptedCount((c) => c + 1);
        return true;
      } catch {
        // Fallback to WebSocket relay
      }
    }

    if (!strictP2PRef.current && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'e2ee:envelope',
          targetPeerId: remotePeerRef.current?.peerId,
          envelope,
        })
      );
      setPacketsEncryptedCount((c) => c + 1);
      return true;
    }

    return false;
  }, []);

  const isOfflineMode = useCallback(() => networkProfileRef.current === 'offline', []);

  const sendEvent = useCallback(
    async (event: BridgeEvent, options?: { queueIfOffline?: boolean }): Promise<boolean> => {
      if (
        event.kind.startsWith('input:') &&
        (permissionsRef.current.viewOnly || !permissionsRef.current.allowControl)
      ) {
        return false;
      }
      const queueIfOffline = options?.queueIfOffline ?? true;
      const aesKey = aesKeyRef.current;
      const canUseDirect = Boolean(dcRef.current && dcRef.current.readyState === 'open');
      const canUseRelay = Boolean(
        !strictP2PRef.current && wsRef.current && wsRef.current.readyState === WebSocket.OPEN
      );
      const isOnline = !isOfflineMode() && aesKey !== null && (canUseDirect || canUseRelay);

      if (!isOnline || !aesKey) {
        if (queueIfOffline) {
          await enqueueOfflinePacket({
            id: crypto.randomUUID(),
            event,
            createdAt: Date.now(),
          });
          const q = await getQueuedPackets();
          setQueuedCount(q.length + pendingFilesRef.current.size);
        }
        return false;
      }

      const envelope = await encryptJsonPayload(aesKey, event);
      const sent = await transmitRawEnvelope(envelope);
      if (!sent && queueIfOffline) {
        await enqueueOfflinePacket({
          id: envelope.id,
          event,
          createdAt: Date.now(),
        });
        const q = await getQueuedPackets();
        setQueuedCount(q.length + pendingFilesRef.current.size);
      }
      return sent;
    },
    [transmitRawEnvelope]
  );

  const streamSingleFile = useCallback(
    async (transferId: string, file: File) => {
      const aesKey = aesKeyRef.current;
      if (!aesKey || networkProfileRef.current === 'offline') {
        return false;
      }
      if (deletedTransferIdsRef.current.has(transferId)) {
        return false;
      }

      const arrayBuf = await file.arrayBuffer();
      if (deletedTransferIdsRef.current.has(transferId)) {
        return false;
      }
      const hash = await sha256Hex(arrayBuf);
      if (deletedTransferIdsRef.current.has(transferId)) {
        return false;
      }
      const useBinaryDc = Boolean(dcRef.current && dcRef.current.readyState === 'open');
      const chunkSize = useBinaryDc
        ? networkProfileRef.current === 'low-bandwidth'
          ? 64 * 1024
          : 256 * 1024
        : networkProfileRef.current === 'low-bandwidth'
        ? 16 * 1024
        : 44 * 1024;
      const totalChunks = Math.max(1, Math.ceil(arrayBuf.byteLength / chunkSize));
      const startedAt = Date.now();

      await sendEvent(
        {
          kind: 'file:meta',
          transferId,
          name: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          totalChunks,
          sha256: hash,
          senderRole: role,
        },
        { queueIfOffline: false }
      );

      setFileTransfers((prev) =>
        prev.map((f) =>
          f.transferId === transferId ? { ...f, status: 'transferring', sha256: hash } : f
        )
      );

      const bytes = new Uint8Array(arrayBuf);
      let lastUiUpdate = 0;

      for (let i = 0; i < totalChunks; i++) {
        if (
          deletedTransferIdsRef.current.has(transferId) ||
          isOfflineMode() ||
          !aesKeyRef.current
        ) {
          return false;
        }
        const slice = bytes.subarray(i * chunkSize, (i + 1) * chunkSize);

        if (useBinaryDc && dcRef.current && dcRef.current.readyState === 'open') {
          // Backpressure drain check for full Xender-speed zero-lag DataChannel streaming
          while (dcRef.current.bufferedAmount > 1024 * 1024) {
            await new Promise((r) => setTimeout(r, 6));
            if (
              deletedTransferIdsRef.current.has(transferId) ||
              dcRef.current.readyState !== 'open'
            ) {
              return false;
            }
          }
          const frame = await encryptBinaryFileFrame(aesKeyRef.current, transferId, i, slice);
          if (deletedTransferIdsRef.current.has(transferId)) return false;
          dcRef.current.send(frame);
          setPacketsEncryptedCount((c) => c + 1);
        } else {
          const sent = await sendEvent(
            {
              kind: 'file:chunk',
              transferId,
              index: i,
              dataBase64: arrayBufferToBase64(slice),
            },
            { queueIfOffline: false }
          );
          if (!sent || deletedTransferIdsRef.current.has(transferId)) return false;
          if (networkProfileRef.current === 'low-bandwidth') {
            await new Promise((r) => setTimeout(r, 18));
          } else if (i % 4 === 0) {
            await new Promise((r) => setTimeout(r, 2));
          }
        }

        const now = Date.now();
        if (now - lastUiUpdate > 65 || i === totalChunks - 1) {
          lastUiUpdate = now;
          const pct = Math.min(99, Math.round(((i + 1) / totalChunks) * 100));
          const elapsed = Math.max(0.05, (now - startedAt) / 1000);
          const sentBytes = Math.min(file.size, (i + 1) * chunkSize);
          setFileTransfers((prev) =>
            prev.map((f) =>
              f.transferId === transferId
                ? { ...f, progress: pct, speedBytesPerSec: sentBytes / elapsed }
                : f
            )
          );
        }
      }

      if (deletedTransferIdsRef.current.has(transferId)) {
        return false;
      }

      await sendEvent({ kind: 'file:complete', transferId }, { queueIfOffline: false });
      const elapsed = Math.max(0.05, (Date.now() - startedAt) / 1000);
      const blobUrl = URL.createObjectURL(file);
      if (deletedTransferIdsRef.current.has(transferId)) {
        URL.revokeObjectURL(blobUrl);
        return false;
      }
      const doneRecord: FileTransferItem = {
        transferId,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        direction: 'outbound',
        status: 'verified',
        progress: 100,
        speedBytesPerSec: file.size / elapsed,
        sha256: hash,
        timestamp: Date.now(),
        blobUrl,
        bytesData: arrayBuf,
      };
      setFileTransfers((prev) =>
        prev.map((f) => (f.transferId === transferId ? doneRecord : f))
      );
      await saveFileRecord(doneRecord);
      playSubtleChime('transfer');
      return true;
    },
    [isOfflineMode, role, sendEvent]
  );

  const flushOfflineQueue = useCallback(async () => {
    if (isOfflineMode() || !aesKeyRef.current) return;

    const queued = await getQueuedPackets();
    for (const pkt of queued) {
      if (isOfflineMode() || !aesKeyRef.current) break;
      const envelope = await encryptJsonPayload(aesKeyRef.current, pkt.event);
      const sent = await transmitRawEnvelope(envelope);
      if (sent) {
        await removeQueuedPacket(pkt.id);
      } else {
        break;
      }
    }

    for (const [transferId, file] of Array.from(pendingFilesRef.current.entries())) {
      if (isOfflineMode() || !aesKeyRef.current) break;
      const ok = await streamSingleFile(transferId, file);
      if (ok) {
        pendingFilesRef.current.delete(transferId);
      }
    }

    const remaining = await getQueuedPackets();
    setQueuedCount(remaining.length + pendingFilesRef.current.size);
  }, [isOfflineMode, streamSingleFile, transmitRawEnvelope]);

  // Flush queue automatically when network profile switches away from offline
  useEffect(() => {
    if (networkProfile !== 'offline' && stage === 'connected') {
      flushOfflineQueue();
    }
  }, [networkProfile, stage, flushOfflineQueue]);

  const pushSystemConnectionNotice = useCallback(
    async (status: 'connected' | 'disconnected', otherName: string, otherPlatform: string) => {
      const now = Date.now();
      const notice: ConnectionNotice = {
        id: crypto.randomUUID(),
        status,
        deviceName: otherName,
        platform: otherPlatform,
        timestamp: now,
      };
      setConnectionNotice(notice);

      const title =
        status === 'connected'
          ? `Connected to ${otherName}`
          : `Disconnected from ${otherName}`;
      const body =
        status === 'connected'
          ? `${otherPlatform} · End-to-End Encrypted session active`
          : 'Direct connection closed cleanly.';
      void showDeviceNotification(title, {
        body,
        tag: 'airdesk-connection',
      });
    },
    []
  );

  const requestDeviceNotifications = useCallback(async () => {
    const res = await ensureDeviceNotificationPermission();
    setNotificationPermission(res);
    return res;
  }, []);

  // Compute persistent active-sharing status & mirror it to the OS Notification Tray
  const activeUploadCount = fileTransfers.filter(
    (f) => f.direction === 'outbound' && f.status === 'transferring'
  ).length;
  const recentOutboundFilesCount = fileTransfers.filter(
    (f) =>
      f.direction === 'outbound' &&
      (f.status === 'completed' || f.status === 'verified') &&
      Date.now() - f.timestamp < 5 * 60 * 1000
  ).length;

  const sharingParts: string[] = [];
  if (localStream && localStreamSource !== 'none') {
    sharingParts.push(
      localStreamSource === 'screen'
        ? 'Screen'
        : localStreamSource === 'camera'
        ? 'Camera'
        : localStreamSource === 'laptop'
        ? 'Laptop Screen'
        : 'Audio'
    );
  }
  if (audioSharing) {
    sharingParts.push('Microphone Audio');
  }
  if (activeUploadCount > 0) {
    sharingParts.push(`Files (${activeUploadCount} sending)`);
  } else if (stage === 'connected' && recentOutboundFilesCount > 0) {
    sharingParts.push('Shared Files');
  }
  if (externalSharingLabel) {
    sharingParts.push(externalSharingLabel);
  }

  const targetDeviceLabel = remotePeer?.deviceName || 'Connected Device';
  const activeSharingNotice =
    sharingParts.length > 0
      ? {
          active: true,
          items: sharingParts,
          targetDevice: targetDeviceLabel,
          message: `You are sharing ${sharingParts.join(', ')} to ${targetDeviceLabel} · E2EE Active`,
        }
      : null;
  const activeSharingMessage = activeSharingNotice?.message ?? null;

  useEffect(() => {
    if (activeSharingMessage) {
      void showDeviceNotification('LocalDesk · Sharing Data', {
        body: activeSharingMessage,
        tag: 'airdesk-sharing-live',
        requireInteraction: true,
        silent: true,
      });
    } else {
      void clearDeviceNotificationByTag('airdesk-sharing-live');
    }
  }, [activeSharingMessage]);

  const setupPeerConnection = useCallback(
    (createOffer: boolean, targetPeerId: string) => {
      if (pcRef.current) {
        pcRef.current.close();
      }
      const pc = new RTCPeerConnection(RTC_CONFIG);
      pcRef.current = pc;

      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((track) => pc.addTrack(track, localStreamRef.current!));
      }

      pc.ontrack = (ev) => {
        const inbound = ev.streams?.[0] ?? new MediaStream([ev.track]);
        const publish = () => {
          setRemoteStream(new MediaStream(inbound.getTracks()));
        };
        if (ev.track.readyState === 'live' && !ev.track.muted) {
          publish();
        }
        ev.track.onunmute = publish;
        ev.track.onended = () => {
          const remaining = inbound.getTracks().filter((t) => t.readyState === 'live');
          setRemoteStream(remaining.length > 0 ? new MediaStream(remaining) : null);
        };
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate && wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'webrtc:ice',
              targetPeerId,
              candidate: ev.candidate,
            })
          );
        }
      };

      const wireDataChannel = (dc: RTCDataChannel) => {
        dc.binaryType = 'arraybuffer';
        dcRef.current = dc;
        dc.onopen = () => {
          setTransportMode('webrtc-p2p');
          flushOfflineQueue();
        };
        dc.onclose = () => {
          setTransportMode('ws-relay');
        };
        dc.onmessage = (msgEvent) => {
          const payload = msgEvent.data;
          msgQueueRef.current = msgQueueRef.current
            .then(async () => {
              if (payload instanceof ArrayBuffer && aesKeyRef.current) {
                const { transferId, index, chunk } = await decryptBinaryFileFrame(
                  aesKeyRef.current,
                  payload
                );
                if (deletedTransferIdsRef.current.has(transferId)) return;
                const buf = incomingFilesRef.current.get(transferId);
                if (!buf) return;
                if (!buf.chunks[index]) {
                  buf.chunks[index] = chunk;
                  buf.receivedCount += 1;
                }
                const now = Date.now();
                if (
                  now - lastChunkUiUpdateRef.current > 65 ||
                  buf.receivedCount >= buf.meta.totalChunks
                ) {
                  lastChunkUiUpdateRef.current = now;
                  const pct = Math.min(
                    99,
                    Math.round((buf.receivedCount / Math.max(1, buf.meta.totalChunks)) * 100)
                  );
                  const elapsedSec = Math.max(0.05, (now - buf.startedAt) / 1000);
                  const bytesSoFar =
                    (buf.receivedCount / Math.max(1, buf.meta.totalChunks)) * buf.meta.size;
                  setFileTransfers((prev) =>
                    prev.map((f) =>
                      f.transferId === transferId
                        ? { ...f, progress: pct, speedBytesPerSec: bytesSoFar / elapsedSec }
                        : f
                    )
                  );
                }
                return;
              }

              if (typeof payload === 'string') {
                const parsed = JSON.parse(payload) as {
                  type: string;
                  envelope?: EncryptedEnvelope;
                };
                if (parsed.type === 'e2ee:envelope' && parsed.envelope && aesKeyRef.current) {
                  const decrypted = await decryptJsonPayload<BridgeEvent>(
                    aesKeyRef.current,
                    parsed.envelope
                  );
                  await handleDecryptedEvent(decrypted);
                }
              }
            })
            .catch(() => {});
        };
      };

      if (createOffer) {
        const dc = pc.createDataChannel('airdesk-data', { ordered: true });
        wireDataChannel(dc);
        pc.createOffer()
          .then((offer) => pc.setLocalDescription(offer).then(() => offer))
          .then((offer) => {
            wsRef.current?.send(
              JSON.stringify({
                type: 'webrtc:offer',
                targetPeerId,
                offer,
              })
            );
          })
          .catch(() => {});
      } else {
        pc.ondatachannel = (ev) => {
          wireDataChannel(ev.channel);
        };
      }

      return pc;
    },
    [flushOfflineQueue, handleDecryptedEvent]
  );

  // Main WebSocket connection + exponential backoff reconnect loop
  useEffect(() => {
    let disposed = false;
    manualDisconnectedRef.current = false;

    const connect = async () => {
      if (disposed || manualDisconnectedRef.current) return;
      if (networkProfileRef.current === 'offline') {
        setStage('disconnected');
        return;
      }

      setStage(reconnectAttemptRef.current > 0 ? 'reconnecting' : 'connecting');

      if (!keyPairRef.current) {
        keyPairRef.current = await generateSessionKeyPair();
      }

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        reconnectAttemptRef.current = 0;
        setStage('waiting-peer');

        ws.send(
          JSON.stringify({
            type: 'room:join',
            roomCode,
            meta: {
              peerId: peerIdRef.current,
              role,
              deviceName,
              platform,
              publicKeyJwk: keyPairRef.current?.publicKeyJwk,
            } satisfies PeerMetadata,
          })
        );
      };

      ws.onmessage = async (event) => {
        try {
          const msg = JSON.parse(event.data) as Record<string, unknown>;
          const type = msg.type as string;

          if (type === 'room:full') {
            setRoomError(String(msg.message || 'Pairing room already has 2 connected devices.'));
            setStage('disconnected');
            return;
          }

          if (type === 'pong' && typeof msg.clientTime === 'number') {
            setRttMs(Math.max(1, Date.now() - msg.clientTime));
            return;
          }

          if (type === 'room:state' || type === 'peer:joined' || type === 'peer:updated') {
            setRoomError(null);
            const peers = (msg.peers as PeerMetadata[]) || [];
            const other = peers.find((p) => p.peerId !== peerIdRef.current) ?? null;

            if (!other) {
              remotePeerRef.current = null;
              setRemotePeer(null);
              aesKeyRef.current = null;
              setFingerprint(null);
              setRemoteStream(null);
              setStage('waiting-peer');
              return;
            }

            const isNewPeer = remotePeerRef.current?.peerId !== other.peerId;
            remotePeerRef.current = other;
            setRemotePeer(other);

            if (other.publicKeyJwk && keyPairRef.current) {
              setStage('handshaking');
              const derived = await deriveSharedAesKey(
                keyPairRef.current.privateKey,
                other.publicKeyJwk
              );
              aesKeyRef.current = derived;
              const fp = await computeSessionFingerprint(
                keyPairRef.current.publicKeyJwk,
                other.publicKeyJwk
              );
              setFingerprint(fp);
              setStage('connected');

              const deviceRecord: SavedDevice = {
                roomCode,
                deviceName: other.deviceName,
                platform: other.platform,
                fingerprint: fp,
                lastConnectedAt: Date.now(),
                hasUnattendedAuth: Boolean(connectPasswordHashRef.current),
              };
              await saveDeviceRecord(deviceRecord);
              setSavedDevices(await loadSavedDevices());

              if (isNewPeer) {
                playSubtleChime('connect');
                await pushSystemConnectionNotice('connected', other.deviceName, other.platform);
                if (role === 'desktop') {
                  setupPeerConnection(true, other.peerId);
                  setAuthStatus('pending');
                  const authEnv = await encryptJsonPayload(derived, {
                    kind: 'session:auth_request',
                    passwordHash: connectPasswordHashRef.current,
                    deviceName,
                    platform,
                  } satisfies BridgeEvent);
                  ws.send(
                    JSON.stringify({
                      type: 'e2ee:envelope',
                      targetPeerId: other.peerId,
                      envelope: authEnv,
                    })
                  );
                } else if (requireApprovalRef.current || unattendedHashRef.current) {
                  setPendingAuthRequest({
                    deviceName: other.deviceName,
                    platform: other.platform,
                  });
                }
              }
              await flushOfflineQueue();
            }
            return;
          }

          if (type === 'peer:left') {
            const prevPeer = remotePeerRef.current;
            if (prevPeer) {
              await pushSystemConnectionNotice('disconnected', prevPeer.deviceName, prevPeer.platform);
            }
            remotePeerRef.current = null;
            setRemotePeer(null);
            aesKeyRef.current = null;
            setFingerprint(null);
            setRemoteStream(null);
            setPendingAuthRequest(null);
            setAuthStatus('idle');
            setPrivacyCurtain(false);
            setTransportMode('ws-relay');
            setStage('waiting-peer');
            return;
          }

          if (type === 'webrtc:offer' && msg.offer && typeof msg.fromPeerId === 'string') {
            const pc =
              pcRef.current && pcRef.current.signalingState !== 'closed'
                ? pcRef.current
                : setupPeerConnection(false, msg.fromPeerId);
            if (pc.signalingState !== 'stable') {
              await pc.setLocalDescription({ type: 'rollback' });
            }
            await pc.setRemoteDescription(new RTCSessionDescription(msg.offer as RTCSessionDescriptionInit));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            ws.send(
              JSON.stringify({
                type: 'webrtc:answer',
                targetPeerId: msg.fromPeerId,
                answer,
              })
            );
            return;
          }

          if (type === 'webrtc:answer' && msg.answer && pcRef.current) {
            if (pcRef.current.signalingState === 'have-local-offer') {
              await pcRef.current.setRemoteDescription(
                new RTCSessionDescription(msg.answer as RTCSessionDescriptionInit)
              );
            }
            return;
          }

          if (type === 'webrtc:ice' && msg.candidate && pcRef.current) {
            await pcRef.current.addIceCandidate(
              new RTCIceCandidate(msg.candidate as RTCIceCandidateInit)
            );
            return;
          }

          if (type === 'e2ee:envelope' && msg.envelope && aesKeyRef.current) {
            const envelope = msg.envelope as EncryptedEnvelope;
            msgQueueRef.current = msgQueueRef.current
              .then(async () => {
                if (!aesKeyRef.current) return;
                const decrypted = await decryptJsonPayload<BridgeEvent>(
                  aesKeyRef.current,
                  envelope
                );
                await handleDecryptedEvent(decrypted);
              })
              .catch(() => {});
          }
        } catch {
          // Ignore malformed signaling messages
        }
      };

      ws.onclose = () => {
        if (disposed || manualDisconnectedRef.current) return;
        setTransportMode('ws-relay');
        if (networkProfileRef.current === 'offline') {
          setStage('disconnected');
          return;
        }
        setStage('reconnecting');
        const delay = Math.min(8000, 500 * Math.pow(2, reconnectAttemptRef.current));
        reconnectAttemptRef.current += 1;
        reconnectTimerRef.current = window.setTimeout(connect, delay);
      };
    };

    connect();

    const pingInterval = window.setInterval(() => {
      if (
        networkProfileRef.current !== 'offline' &&
        wsRef.current &&
        wsRef.current.readyState === WebSocket.OPEN
      ) {
        wsRef.current.send(JSON.stringify({ type: 'ping', clientTime: Date.now() }));
      }
    }, 3000);

    return () => {
      disposed = true;
      window.clearInterval(pingInterval);
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
      pcRef.current?.close();
    };
  }, [roomCode, role, deviceName, platform, connectNonce, flushOfflineQueue, handleDecryptedEvent, setupPeerConnection]);

  // Handle network profile toggling to/from offline
  const changeNetworkProfile = useCallback(
    (profile: NetworkProfile) => {
      setNetworkProfile(profile);
      networkProfileRef.current = profile;
      if (profile === 'offline') {
        setStage('disconnected');
        setRttMs(null);
      } else if (wsRef.current?.readyState === WebSocket.OPEN) {
        setStage(remotePeerRef.current ? 'connected' : 'waiting-peer');
        flushOfflineQueue();
      } else {
        // Reconnect immediately when coming back online
        wsRef.current?.close();
      }
    },
    [flushOfflineQueue]
  );

  // Public helpers for UI actions
  const sendClipboard = useCallback(
    async (text: string) => {
      const trimmed = text;
      if (!trimmed) return;
      const id = crypto.randomUUID();
      const timestamp = Date.now();
      const item: ClipboardItem = {
        id,
        text: trimmed,
        sourceDevice: deviceName,
        direction: 'outbound',
        timestamp,
        encrypted: true,
      };
      setClipboardHistory((prev) => [item, ...prev].slice(0, 40));
      await saveClipboardItem(item);
      await sendEvent({
        kind: 'clipboard:sync',
        id,
        text: trimmed,
        sourceDevice: deviceName,
        timestamp,
      });
    },
    [deviceName, sendEvent]
  );

  const sendFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      for (const file of list) {
        const transferId = crypto.randomUUID();
        const isOnline =
          networkProfileRef.current !== 'offline' &&
          aesKeyRef.current !== null &&
          (wsRef.current?.readyState === WebSocket.OPEN ||
            dcRef.current?.readyState === 'open');

        const initialRecord: FileTransferItem = {
          transferId,
          name: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          direction: 'outbound',
          status: isOnline ? 'transferring' : 'queued-offline',
          progress: 0,
          speedBytesPerSec: 0,
          sha256: 'pending',
          timestamp: Date.now(),
          blobUrl: URL.createObjectURL(file),
        };
        setFileTransfers((prev) => [initialRecord, ...prev]);

        if (!isOnline) {
          pendingFilesRef.current.set(transferId, file);
          const q = await getQueuedPackets();
          setQueuedCount(q.length + pendingFilesRef.current.size);
        } else {
          const ok = await streamSingleFile(transferId, file);
          if (!ok) {
            pendingFilesRef.current.set(transferId, file);
            setFileTransfers((prev) =>
              prev.map((f) =>
                f.transferId === transferId ? { ...f, status: 'queued-offline' } : f
              )
            );
            const q = await getQueuedPackets();
            setQueuedCount(q.length + pendingFilesRef.current.size);
          }
        }
      }
    },
    [streamSingleFile]
  );

  const removeFileFromVault = useCallback(async (transferId: string) => {
    deletedTransferIdsRef.current.add(transferId);
    pendingFilesRef.current.delete(transferId);
    incomingFilesRef.current.delete(transferId);
    setFileTransfers((prev) => {
      for (const f of prev) {
        if (f.transferId === transferId && f.blobUrl) {
          URL.revokeObjectURL(f.blobUrl);
        }
      }
      return prev.filter((f) => f.transferId !== transferId);
    });
    await deleteFileRecord(transferId);
    await deleteQueuedPacketsMatching(
      (p) =>
        (p.event.kind === 'file:meta' ||
          p.event.kind === 'file:chunk' ||
          p.event.kind === 'file:complete') &&
        p.event.transferId === transferId
    );
    const q = await getQueuedPackets();
    setQueuedCount(q.length + pendingFilesRef.current.size);
  }, []);

  const clearAllFiles = useCallback(async () => {
    for (const id of pendingFilesRef.current.keys()) {
      deletedTransferIdsRef.current.add(id);
    }
    for (const id of incomingFilesRef.current.keys()) {
      deletedTransferIdsRef.current.add(id);
    }
    pendingFilesRef.current.clear();
    incomingFilesRef.current.clear();
    setFileTransfers((prev) => {
      for (const f of prev) {
        deletedTransferIdsRef.current.add(f.transferId);
        if (f.blobUrl) {
          URL.revokeObjectURL(f.blobUrl);
        }
      }
      return [];
    });
    await clearFilesVault();
    await deleteQueuedPacketsMatching(
      (p) =>
        p.event.kind === 'file:meta' ||
        p.event.kind === 'file:chunk' ||
        p.event.kind === 'file:complete'
    );
    const q = await getQueuedPackets();
    setQueuedCount(q.length);
  }, []);

  const deleteClipboardItem = useCallback(async (id: string) => {
    deletedClipboardIdsRef.current.add(id);
    setClipboardHistory((prev) => prev.filter((c) => c.id !== id));
    await deleteClipboardRecord(id);
    await deleteQueuedPacketsMatching(
      (p) => p.event.kind === 'clipboard:sync' && p.event.id === id
    );
    const q = await getQueuedPackets();
    setQueuedCount(q.length + pendingFilesRef.current.size);
  }, []);

  const clearClipboardHistory = useCallback(async () => {
    setClipboardHistory((prev) => {
      for (const c of prev) {
        deletedClipboardIdsRef.current.add(c.id);
      }
      return [];
    });
    await clearClipboardHistoryStore();
    await deleteQueuedPacketsMatching((p) => p.event.kind === 'clipboard:sync');
    const q = await getQueuedPackets();
    setQueuedCount(q.length + pendingFilesRef.current.size);
  }, []);

  const attachMediaStream = useCallback(
    async (
      stream: MediaStream | null,
      source: 'screen' | 'camera' | 'laptop' | 'audio' | 'none' = stream ? 'screen' : 'none'
    ) => {
      localStreamRef.current = stream;
      setLocalStream(stream);
      setLocalStreamSource(stream ? source : 'none');

      await sendEvent(
        {
          kind: 'stream:state',
          active: Boolean(stream),
          source: stream ? source : 'none',
        },
        { queueIfOffline: false }
      );

      const pc = pcRef.current;
      if (pc && pc.signalingState !== 'closed' && remotePeerRef.current) {
        const senders = pc.getSenders();
        const videoTrack = stream?.getVideoTracks()[0] ?? null;
        const audioTrack = stream?.getAudioTracks()[0] ?? null;

        const videoSender = senders.find((s) => s.track?.kind === 'video');
        if (videoSender) {
          await videoSender.replaceTrack(videoTrack);
        } else if (videoTrack && stream) {
          pc.addTrack(videoTrack, stream);
        }

        const audioSender = senders.find((s) => s.track?.kind === 'audio');
        if (audioSender && audioTrack) {
          await audioSender.replaceTrack(audioTrack);
        } else if (audioTrack && stream) {
          pc.addTrack(audioTrack, stream);
        }

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        wsRef.current?.send(
          JSON.stringify({
            type: 'webrtc:offer',
            targetPeerId: remotePeerRef.current.peerId,
            offer,
          })
        );
      }
    },
    [sendEvent]
  );

  const triggerCallState = useCallback(
    async (call: ActiveCall | null) => {
      setActiveCall(call);
      if (call) {
        await sendEvent({
          kind: 'call:state',
          callId: call.callId,
          status: call.status,
          callerName: call.callerName,
          callerNumber: call.callerNumber,
          direction: call.direction,
        });
      }
    },
    [sendEvent]
  );

  const sendCallAction = useCallback(
    async (
      action: Extract<BridgeEvent, { kind: 'call:action' }>['action'],
      extra?: { smsText?: string; digit?: string; number?: string; muted?: boolean; speakerOn?: boolean }
    ) => {
      const callId = activeCall?.callId ?? crypto.randomUUID();
      if (action === 'answer') {
        setActiveCall((prev) =>
          prev ? { ...prev, status: 'active', startedAt: Date.now() } : null
        );
      } else if (action === 'decline' || action === 'decline_sms' || action === 'hangup') {
        setActiveCall(null);
      } else if (action === 'dial' && extra?.number) {
        const newCall: ActiveCall = {
          callId,
          status: 'active',
          callerName: extra.number,
          callerNumber: extra.number,
          direction: 'outgoing',
          startedAt: Date.now(),
          muted: false,
          speakerOn: true,
          audioRoutedToLaptop: true,
        };
        setActiveCall(newCall);
      } else if (action === 'mute') {
        setActiveCall((prev) => (prev ? { ...prev, muted: Boolean(extra?.muted) } : null));
      } else if (action === 'speaker') {
        setActiveCall((prev) =>
          prev ? { ...prev, speakerOn: Boolean(extra?.speakerOn) } : null
        );
      }

      await sendEvent({
        kind: 'call:action',
        callId,
        action,
        ...extra,
      });
    },
    [activeCall, sendEvent]
  );

  const pushNotification = useCallback(
    async (notif: Omit<NotificationItem, 'id' | 'timestamp'>) => {
      const full: NotificationItem = {
        ...notif,
        id: crypto.randomUUID(),
        timestamp: Date.now(),
      };
      setNotifications((prev) => [full, ...prev].slice(0, 50));
      await saveNotificationRecord(full);
      await sendEvent({
        kind: 'notification:push',
        ...full,
      });
    },
    [sendEvent]
  );

  const replyNotification = useCallback(
    async (notificationId: string, replyText: string) => {
      if (deletedNotificationIdsRef.current.has(notificationId)) return;
      setNotifications((prev) =>
        prev.map((n) => {
          if (n.id !== notificationId) return n;
          const updated = { ...n, repliedText: replyText };
          void saveNotificationRecord(updated);
          return updated;
        })
      );
      await sendEvent({
        kind: 'notification:reply',
        notificationId,
        replyText,
      });
    },
    [sendEvent]
  );

  const dismissNotification = useCallback(
    async (notificationId: string) => {
      deletedNotificationIdsRef.current.add(notificationId);
      setNotifications((prev) => prev.filter((n) => n.id !== notificationId));
      await deleteNotificationRecord(notificationId);
      await deleteQueuedPacketsMatching(
        (p) => p.event.kind === 'notification:push' && p.event.id === notificationId
      );
      const q = await getQueuedPackets();
      setQueuedCount(q.length + pendingFilesRef.current.size);
      await sendEvent(
        {
          kind: 'notification:dismiss',
          notificationId,
        },
        { queueIfOffline: false }
      );
    },
    [sendEvent]
  );

  const clearAllNotifications = useCallback(async () => {
    setNotifications((prev) => {
      for (const n of prev) {
        deletedNotificationIdsRef.current.add(n.id);
      }
      return [];
    });
    await clearNotificationsStore();
    await deleteQueuedPacketsMatching((p) => p.event.kind === 'notification:push');
    const q = await getQueuedPackets();
    setQueuedCount(q.length + pendingFilesRef.current.size);
  }, []);

  const updatePermissions = useCallback(
    async (patch: Partial<SessionPermissions>) => {
      const next = { ...permissionsRef.current, ...patch };
      setPermissions(next);
      permissionsRef.current = next;
      await sendEvent({ kind: 'session:permissions_update', permissions: next });
    },
    [sendEvent]
  );

  const approvePendingPeer = useCallback(
    async (perms?: Partial<SessionPermissions>) => {
      const finalPerms = { ...permissionsRef.current, ...perms };
      setPermissions(finalPerms);
      permissionsRef.current = finalPerms;
      setPendingAuthRequest(null);
      setAuthStatus('approved');
      await sendEvent({
        kind: 'session:auth_response',
        approved: true,
        permissions: finalPerms,
      });
    },
    [sendEvent]
  );

  const rejectPendingPeer = useCallback(async () => {
    setPendingAuthRequest(null);
    setAuthStatus('rejected');
    await sendEvent({
      kind: 'session:auth_response',
      approved: false,
      reason: 'Access declined on remote device',
      permissions: permissionsRef.current,
    });
  }, [sendEvent]);

  const togglePrivacyCurtain = useCallback(
    async (nextVal?: boolean) => {
      const next = typeof nextVal === 'boolean' ? nextVal : !privacyCurtain;
      setPrivacyCurtain(next);
      await sendEvent({ kind: 'privacy:curtain', enabled: next });
    },
    [privacyCurtain, sendEvent]
  );

  const sendChatMessage = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      const msg: ChatMessage = {
        id: crypto.randomUUID(),
        senderRole: role,
        senderName: deviceName,
        text: clean,
        timestamp: Date.now(),
      };
      setChatMessages((prev) => [...prev, msg].slice(-60));
      await sendEvent({
        kind: 'chat:message',
        ...msg,
      });
    },
    [deviceName, role, sendEvent]
  );

  const sendLaserPoint = useCallback(
    async (x: number, y: number, strokeId: string, clear?: boolean) => {
      if (clear) {
        setLaserPoints([]);
      } else {
        setLaserPoints((prev) => [
          ...prev.slice(-80),
          { id: crypto.randomUUID(), x, y, strokeId, createdAt: Date.now() },
        ]);
      }
      await sendEvent(
        { kind: 'laser:point', x, y, strokeId, clear },
        { queueIfOffline: false }
      );
    },
    [sendEvent]
  );

  const setVideoQuality = useCallback(
    async (quality: VideoQualityPreset) => {
      setVideoQualityState(quality);
      const pc = pcRef.current;
      if (pc) {
        const bitrate =
          quality === 'high'
            ? 5_000_000
            : quality === 'fast'
            ? 1_200_000
            : quality === 'balanced'
            ? 2_500_000
            : 3_500_000;
        const maxFps = quality === 'fast' ? 24 : 30;
        for (const sender of pc.getSenders()) {
          if (sender.track?.kind === 'video') {
            try {
              const params = sender.getParameters();
              if (!params.encodings || params.encodings.length === 0) {
                params.encodings = [{}];
              }
              params.encodings[0].maxBitrate = bitrate;
              params.encodings[0].maxFramerate = maxFps;
              await sender.setParameters(params);
            } catch {
              // Some browsers restrict setParameters before track start
            }
          }
        }
      }
      await sendEvent({ kind: 'quality:set', quality }, { queueIfOffline: false });
    },
    [sendEvent]
  );

  const toggleAudioShare = useCallback(async () => {
    const pc = pcRef.current;
    if (audioSharing) {
      if (audioTrackRef.current) {
        audioTrackRef.current.stop();
        if (pc) {
          const sender = pc.getSenders().find((s) => s.track === audioTrackRef.current);
          if (sender) pc.removeTrack(sender);
        }
        audioTrackRef.current = null;
      }
      setAudioSharing(false);
      if (pc && pc.signalingState !== 'closed' && remotePeerRef.current) {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        wsRef.current?.send(
          JSON.stringify({
            type: 'webrtc:offer',
            targetPeerId: remotePeerRef.current.peerId,
            offer,
          })
        );
      }
      return;
    }

    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const track = mic.getAudioTracks()[0];
      if (!track) return;
      audioTrackRef.current = track;
      setAudioSharing(true);
      if (pc && pc.signalingState !== 'closed' && remotePeerRef.current) {
        pc.addTrack(track, mic);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        wsRef.current?.send(
          JSON.stringify({
            type: 'webrtc:offer',
            targetPeerId: remotePeerRef.current.peerId,
            offer,
          })
        );
      }
    } catch {
      setAudioSharing(false);
    }
  }, [audioSharing]);

  const removeSavedDevice = useCallback(async (targetRoomCode: string) => {
    await deleteSavedDevice(targetRoomCode);
    setSavedDevices(await loadSavedDevices());
  }, []);

  const clearAllSavedDevices = useCallback(async () => {
    await clearSavedDevicesStore();
    setSavedDevices([]);
  }, []);

  const clearChatMessages = useCallback(() => {
    setChatMessages([]);
  }, []);

  const clearAllLocalData = useCallback(async () => {
    for (const id of pendingFilesRef.current.keys()) {
      deletedTransferIdsRef.current.add(id);
    }
    for (const id of incomingFilesRef.current.keys()) {
      deletedTransferIdsRef.current.add(id);
    }
    pendingFilesRef.current.clear();
    incomingFilesRef.current.clear();

    setFileTransfers((prev) => {
      for (const f of prev) {
        deletedTransferIdsRef.current.add(f.transferId);
        if (f.blobUrl) {
          URL.revokeObjectURL(f.blobUrl);
        }
      }
      return [];
    });
    setClipboardHistory((prev) => {
      for (const c of prev) {
        deletedClipboardIdsRef.current.add(c.id);
      }
      return [];
    });
    setNotifications((prev) => {
      for (const n of prev) {
        deletedNotificationIdsRef.current.add(n.id);
      }
      return [];
    });
    setSavedDevices([]);
    setChatMessages([]);
    setQueuedCount(0);

    await purgeAllStoredData();
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('airdesk_last_adb_ip');
    }
  }, []);

  const disconnect = useCallback(() => {
    manualDisconnectedRef.current = true;
    const prevPeer = remotePeerRef.current;
    if (prevPeer) {
      pushSystemConnectionNotice('disconnected', prevPeer.deviceName, prevPeer.platform);
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'room:leave' }));
      wsRef.current.close();
    }
    wsRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
    dcRef.current = null;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    setLocalStream(null);
    setLocalStreamSource('none');
    setRemoteStreamSource('none');
    remotePeerRef.current = null;
    aesKeyRef.current = null;
    setRemotePeer(null);
    setFingerprint(null);
    setRemoteStream(null);
    setPendingAuthRequest(null);
    setAuthStatus('idle');
    setPrivacyCurtain(false);
    setTransportMode('ws-relay');
    setStage('disconnected');
  }, [pushSystemConnectionNotice]);

  const reconnect = useCallback(() => {
    manualDisconnectedRef.current = false;
    reconnectAttemptRef.current = 0;
    setStage('connecting');
    setConnectNonce((n) => n + 1);
  }, []);

  const dismissConnectionNotice = useCallback(() => {
    setConnectionNotice(null);
  }, []);

  return {
    peerId: peerIdRef.current,
    stage,
    transportMode,
    networkProfile,
    setNetworkProfile: changeNetworkProfile,
    strictP2P,
    setStrictP2P,
    roomError,
    rttMs,
    remotePeer,
    fingerprint,
    remoteStream,
    localStream,
    localStreamSource,
    remoteStreamSource,
    attachMediaStream,
    queuedCount,
    packetsEncryptedCount,
    connectionNotice,
    dismissConnectionNotice,
    activeSharingNotice,
    notificationPermission,
    requestDeviceNotifications,
    permissions,
    updatePermissions,
    authStatus,
    authMessage,
    pendingAuthRequest,
    approvePendingPeer,
    rejectPendingPeer,
    privacyCurtain,
    togglePrivacyCurtain,
    chatMessages,
    sendChatMessage,
    clearChatMessages,
    laserPoints,
    sendLaserPoint,
    videoQuality,
    setVideoQuality,
    connectionStats,
    audioSharing,
    toggleAudioShare,
    savedDevices,
    removeSavedDevice,
    clearAllSavedDevices,
    clipboardHistory,
    deleteClipboardItem,
    clearClipboardHistory,
    fileTransfers,
    notifications,
    activeCall,
    sendEvent,
    sendClipboard,
    sendFiles,
    removeFileFromVault,
    clearAllFiles,
    triggerCallState,
    sendCallAction,
    pushNotification,
    replyNotification,
    dismissNotification,
    clearAllNotifications,
    clearAllLocalData,
    flushOfflineQueue,
    disconnect,
    reconnect,
  };
}
