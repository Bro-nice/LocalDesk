import { BridgeEvent, ClipboardItem, FileTransferItem, NotificationItem, SavedDevice } from '../types/bridge';

const DB_NAME = 'LocalDeskOfflineDB';
const DB_VERSION = 2;

export interface QueuedPacket {
  id: string;
  event: BridgeEvent;
  createdAt: number;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('queuedPackets')) {
        db.createObjectStore('queuedPackets', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('clipboardHistory')) {
        db.createObjectStore('clipboardHistory', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('filesVault')) {
        db.createObjectStore('filesVault', { keyPath: 'transferId' });
      }
      if (!db.objectStoreNames.contains('notifications')) {
        db.createObjectStore('notifications', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('savedDevices')) {
        db.createObjectStore('savedDevices', { keyPath: 'roomCode' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T | null> {
  try {
    const db = await openDB();
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = fn(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function enqueueOfflinePacket(packet: QueuedPacket): Promise<void> {
  await withStore('queuedPackets', 'readwrite', (s) => s.put(packet));
}

export async function getQueuedPackets(): Promise<QueuedPacket[]> {
  const res = await withStore<QueuedPacket[]>('queuedPackets', 'readonly', (s) => s.getAll());
  return (res ?? []).sort((a, b) => a.createdAt - b.createdAt);
}

export async function removeQueuedPacket(id: string): Promise<void> {
  await withStore('queuedPackets', 'readwrite', (s) => s.delete(id));
}

export async function deleteQueuedPacketsMatching(
  predicate: (pkt: QueuedPacket) => boolean
): Promise<void> {
  const all = await getQueuedPackets();
  const toDelete = all.filter(predicate);
  if (toDelete.length === 0) return;
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('queuedPackets', 'readwrite');
      const store = tx.objectStore('queuedPackets');
      for (const pkt of toDelete) {
        store.delete(pkt.id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore IndexedDB error
  }
}

export async function clearQueuedPackets(): Promise<void> {
  await withStore('queuedPackets', 'readwrite', (s) => s.clear());
}

export async function saveClipboardItem(item: ClipboardItem): Promise<void> {
  await withStore('clipboardHistory', 'readwrite', (s) => s.put(item));
}

export async function loadClipboardHistory(): Promise<ClipboardItem[]> {
  const res = await withStore<ClipboardItem[]>('clipboardHistory', 'readonly', (s) => s.getAll());
  return (res ?? []).sort((a, b) => b.timestamp - a.timestamp).slice(0, 40);
}

export async function deleteClipboardItem(id: string): Promise<void> {
  await withStore('clipboardHistory', 'readwrite', (s) => s.delete(id));
}

export async function clearClipboardHistory(): Promise<void> {
  await withStore('clipboardHistory', 'readwrite', (s) => s.clear());
}

export async function saveFileRecord(item: FileTransferItem): Promise<void> {
  const MAX_PERSIST_BYTES = 25 * 1024 * 1024;
  const canPersistBytes =
    item.bytesData && item.bytesData.byteLength <= MAX_PERSIST_BYTES;
  const persistable: Omit<FileTransferItem, 'blobUrl'> = {
    transferId: item.transferId,
    name: item.name,
    size: item.size,
    mimeType: item.mimeType,
    direction: item.direction,
    status: item.status,
    progress: item.progress,
    speedBytesPerSec: item.speedBytesPerSec,
    sha256: item.sha256,
    timestamp: item.timestamp,
    bytesData: canPersistBytes ? item.bytesData : undefined,
  };
  await withStore('filesVault', 'readwrite', (s) => s.put(persistable));
}

export async function loadFilesVault(): Promise<FileTransferItem[]> {
  const res = await withStore<FileTransferItem[]>('filesVault', 'readonly', (s) => s.getAll());
  return (res ?? [])
    .map((item) => {
      if (item.bytesData && !item.blobUrl) {
        const blob = new Blob([item.bytesData], { type: item.mimeType || 'application/octet-stream' });
        return { ...item, blobUrl: URL.createObjectURL(blob) };
      }
      return item;
    })
    .sort((a, b) => b.timestamp - a.timestamp);
}

export async function deleteFileRecord(transferId: string): Promise<void> {
  await withStore('filesVault', 'readwrite', (s) => s.delete(transferId));
}

export async function clearFilesVault(): Promise<void> {
  await withStore('filesVault', 'readwrite', (s) => s.clear());
}

export async function saveNotificationRecord(item: NotificationItem): Promise<void> {
  await withStore('notifications', 'readwrite', (s) => s.put(item));
}

export async function loadNotifications(): Promise<NotificationItem[]> {
  const res = await withStore<(NotificationItem & { dismissed?: boolean })[]>(
    'notifications',
    'readonly',
    (s) => s.getAll()
  );
  const all = res ?? [];
  const legacyDismissed = all.filter((n) => n.dismissed);
  if (legacyDismissed.length > 0) {
    try {
      const db = await openDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('notifications', 'readwrite');
        const store = tx.objectStore('notifications');
        for (const item of legacyDismissed) {
          store.delete(item.id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Ignore cleanup error
    }
  }
  return all
    .filter((n) => !n.dismissed)
    .map(({ dismissed: _ignored, ...clean }) => clean)
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 50);
}

export async function deleteNotificationRecord(id: string): Promise<void> {
  await withStore('notifications', 'readwrite', (s) => s.delete(id));
}

export async function clearNotifications(): Promise<void> {
  await withStore('notifications', 'readwrite', (s) => s.clear());
}

export async function saveDeviceRecord(device: SavedDevice): Promise<void> {
  await withStore('savedDevices', 'readwrite', (s) => s.put(device));
}

export async function loadSavedDevices(): Promise<SavedDevice[]> {
  const res = await withStore<SavedDevice[]>('savedDevices', 'readonly', (s) => s.getAll());
  return (res ?? []).sort((a, b) => b.lastConnectedAt - a.lastConnectedAt).slice(0, 20);
}

export async function deleteSavedDevice(roomCode: string): Promise<void> {
  await withStore('savedDevices', 'readwrite', (s) => s.delete(roomCode));
}

export async function clearSavedDevices(): Promise<void> {
  await withStore('savedDevices', 'readwrite', (s) => s.clear());
}

export async function purgeAllStoredData(): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const storeNames = [
        'queuedPackets',
        'clipboardHistory',
        'filesVault',
        'notifications',
        'savedDevices',
      ].filter((name) => db.objectStoreNames.contains(name));
      if (storeNames.length === 0) {
        resolve();
        return;
      }
      const tx = db.transaction(storeNames, 'readwrite');
      for (const name of storeNames) {
        tx.objectStore(name).clear();
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore IndexedDB error
  }
  try {
    if (typeof indexedDB !== 'undefined') {
      indexedDB.deleteDatabase('AirDeskOfflineDB');
    }
  } catch {
    // Ignore legacy cleanup error
  }
}
