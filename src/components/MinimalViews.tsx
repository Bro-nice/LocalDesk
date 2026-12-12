import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Bell,
  Check,
  Clipboard,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  Hash,
  Image as ImageIcon,
  Mic,
  MicOff,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  UploadCloud,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { playDtmfTone } from '../lib/audio';
import { DeviceNotificationPermission } from '../lib/deviceNotifications';
import {
  ActiveCall,
  AdbFileEntry,
  ClipboardItem,
  FileTransferItem,
  NetworkProfile,
  NotificationItem,
} from '../types/bridge';

const DTMF_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

interface FilesViewProps {
  fileTransfers: FileTransferItem[];
  networkProfile: NetworkProfile;
  queuedCount: number;
  onSendFiles: (files: FileList | File[]) => Promise<void>;
  onDeleteFile: (id: string) => Promise<void>;
  onClearFiles?: () => Promise<void>;
  onFlushQueue: () => Promise<void>;
  adbConnected?: boolean;
  adbPath?: string;
  adbFiles?: AdbFileEntry[];
  adbFilesLoading?: boolean;
  onListAdbFiles?: (path: string) => Promise<void>;
  onPullAdbFile?: (path: string) => Promise<void>;
  onPushAdbFile?: (file: File, destDir: string) => Promise<boolean>;
}

export const FilesView: React.FC<FilesViewProps> = ({
  fileTransfers,
  networkProfile,
  queuedCount,
  onSendFiles,
  onDeleteFile,
  onClearFiles,
  onFlushQueue,
  adbConnected = false,
  adbPath = '/sdcard/Download',
  adbFiles = [],
  adbFilesLoading = false,
  onListAdbFiles,
  onPullAdbFile,
  onPushAdbFile,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const adbUploadRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [fileFilter, setFileFilter] = useState<'all' | 'images' | 'videos' | 'docs'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [previewFile, setPreviewFile] = useState<FileTransferItem | null>(null);

  const filteredTransfers = fileTransfers.filter((f) => {
    if (searchQuery.trim() && !f.name.toLowerCase().includes(searchQuery.trim().toLowerCase())) {
      return false;
    }
    if (fileFilter === 'all') return true;
    if (fileFilter === 'images') return f.mimeType.startsWith('image/');
    if (fileFilter === 'videos') return f.mimeType.startsWith('video/') || f.mimeType.startsWith('audio/');
    return !f.mimeType.startsWith('image/') && !f.mimeType.startsWith('video/') && !f.mimeType.startsWith('audio/');
  });

  useEffect(() => {
    if (adbConnected && onListAdbFiles && adbFiles.length === 0) {
      onListAdbFiles(adbPath);
    }
  }, [adbConnected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!previewFile) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewFile(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewFile]);

  const goParent = () => {
    if (!onListAdbFiles) return;
    if (adbPath === '/sdcard' || adbPath === '/storage/emulated/0') return;
    const parts = adbPath.split('/').filter(Boolean);
    parts.pop();
    const next = `/${parts.join('/') || 'sdcard'}`;
    onListAdbFiles(next);
  };

  return (
    <div className={`${adbConnected ? 'max-w-5xl' : 'max-w-2xl'} w-full mx-auto space-y-6`}>
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-display font-semibold text-slate-900 dark:text-white">
            Send &amp; Receive
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Direct device-to-device transfer with end-to-end encryption and zero cloud storage.
          </p>
        </div>
        {queuedCount > 0 && networkProfile !== 'offline' && (
          <button
            type="button"
            onClick={onFlushQueue}
            className="px-3.5 py-2 rounded-xl bg-amber-600 text-white text-xs font-medium whitespace-nowrap"
          >
            Send Queued ({queuedCount})
          </button>
        )}
      </div>

      <div className={`grid grid-cols-1 ${adbConnected ? 'lg:grid-cols-2' : ''} gap-6 items-start`}>
        {/* Direct Encrypted Drop & Vault */}
        <div className="space-y-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (e.dataTransfer.files?.length) onSendFiles(e.dataTransfer.files);
            }}
            onClick={() => inputRef.current?.click()}
            className={`rounded-2xl border-2 border-dashed p-8 text-center cursor-pointer transition-colors bg-white dark:bg-[#12191C] ${
              dragging
                ? 'border-teal-500 bg-teal-500/5'
                : 'border-slate-300 dark:border-slate-700 hover:border-teal-500/70'
            }`}
          >
            <UploadCloud className="w-8 h-8 mx-auto text-teal-600 dark:text-teal-400 mb-2.5" />
            <p className="text-sm font-medium text-slate-900 dark:text-white">
              Drop files here or click to select
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {networkProfile === 'offline'
                ? 'Offline mode active — files queue locally in IndexedDB and send automatically when reconnected'
                : 'Transferred directly from your laptop to your paired phone'}
            </p>
            <div className="mt-3 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  folderInputRef.current?.click();
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                Select Folder
              </button>
            </div>
            <input
              ref={inputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  onSendFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              {...({ webkitdirectory: '' } as Record<string, string>)}
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  onSendFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
          </div>

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                  Transfers ({filteredTransfers.length})
                </div>
                {fileTransfers.length > 0 && onClearFiles && (
                  <button
                    type="button"
                    onClick={() => void onClearFiles()}
                    className="text-xs text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 whitespace-nowrap"
                  >
                    Clear All
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter files..."
                    className="w-36 pl-7 pr-2.5 py-1 text-[11px] rounded-lg bg-white dark:bg-[#12191C] border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
                  />
                </div>
                <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-900">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'images', label: 'Images' },
                      { id: 'videos', label: 'Media' },
                      { id: 'docs', label: 'Docs' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFileFilter(tab.id)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap ${
                        fileFilter === tab.id
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {filteredTransfers.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] py-10 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                {fileTransfers.length === 0
                  ? 'No files transferred yet. Drop any file here or directly onto the phone screen.'
                  : 'No transfers match this category filter.'}
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden">
                {filteredTransfers.map((file) => (
                  <div key={file.transferId} className="p-4 space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <FileText className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                            {file.name}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                            {formatBytes(file.size)} ·{' '}
                            {file.direction === 'outbound' ? 'Sent to phone' : 'Received from phone'} ·{' '}
                            {file.status === 'queued-offline'
                              ? 'Queued offline'
                              : file.status === 'verified'
                              ? `SHA-256 verified${file.speedBytesPerSec > 0 ? ` · ${formatBytes(file.speedBytesPerSec)}/s` : ''}`
                              : file.status === 'transferring'
                              ? `${file.progress}% (${formatBytes(file.speedBytesPerSec)}/s)`
                              : 'Completed'}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {file.blobUrl &&
                          (file.mimeType.startsWith('image/') ||
                            file.mimeType.startsWith('video/') ||
                            file.mimeType.startsWith('audio/')) && (
                            <button
                              type="button"
                              onClick={() => setPreviewFile(file)}
                              className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-teal-600 dark:text-teal-400"
                              title="Preview File"
                              aria-label="Preview File"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                          )}
                        {file.blobUrl && (
                          <a
                            href={file.blobUrl}
                            download={file.name}
                            className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                            title="Save File"
                          >
                            <Download className="w-4 h-4" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => onDeleteFile(file.transferId)}
                          className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 hover:text-rose-500"
                          title="Remove"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                    {file.status === 'transferring' && (
                      <div className="w-full h-1.5 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-teal-600 transition-all duration-150"
                          style={{ width: `${file.progress}%` }}
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Android Storage Explorer (Dual-Pane ADB File Manager) */}
        {adbConnected && (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Phone Storage Explorer
                  </h2>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                    {adbPath}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={goParent}
                    className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-slate-600 dark:text-slate-300"
                    title="Parent Folder"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onListAdbFiles?.(adbPath)}
                    className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-slate-600 dark:text-slate-300"
                    title="Refresh"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${adbFilesLoading ? 'animate-spin' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={() => adbUploadRef.current?.click()}
                    className="px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium whitespace-nowrap"
                  >
                    Upload Here
                  </button>
                  <input
                    ref={adbUploadRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={async (e) => {
                      if (e.target.files?.length && onPushAdbFile) {
                        for (const f of Array.from(e.target.files)) {
                          await onPushAdbFile(f, adbPath);
                        }
                        await onListAdbFiles?.(adbPath);
                        e.target.value = '';
                      }
                    }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {[
                  { label: 'Storage', path: '/sdcard' },
                  { label: 'Download', path: '/sdcard/Download' },
                  { label: 'DCIM', path: '/sdcard/DCIM' },
                  { label: 'Documents', path: '/sdcard/Documents' },
                ].map((q) => (
                  <button
                    key={q.path}
                    type="button"
                    onClick={() => onListAdbFiles?.(q.path)}
                    className={`px-2.5 py-1 rounded-lg border transition-colors ${
                      adbPath === q.path
                        ? 'bg-teal-600/10 border-teal-500/50 text-teal-700 dark:text-teal-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-teal-500'
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[420px] overflow-y-auto">
              {adbFiles.length === 0 ? (
                <div className="py-10 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  {adbFilesLoading ? 'Loading Android directory...' : 'Empty folder or storage permission needed.'}
                </div>
              ) : (
                adbFiles.map((entry) => (
                  <div
                    key={entry.path}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-900/50"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (entry.isDir) onListAdbFiles?.(entry.path);
                      }}
                      className="flex items-center gap-2.5 min-w-0 text-left flex-1"
                    >
                      {entry.isDir ? (
                        <Folder className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                      ) : (
                        <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-900 dark:text-white truncate">
                          {entry.name}
                        </div>
                        {!entry.isDir && (
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {formatBytes(entry.size)}
                          </div>
                        )}
                      </div>
                    </button>

                    {!entry.isDir && (
                      <button
                        type="button"
                        onClick={() => onPullAdbFile?.(entry.path)}
                        className="p-1.5 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0"
                        title="Download to Laptop"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
      {previewFile && previewFile.blobUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${previewFile.name}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setPreviewFile(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-[#12191C] text-white overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-3">
              <span className="text-xs font-medium truncate">{previewFile.name}</span>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={previewFile.blobUrl}
                  download={previewFile.name}
                  className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Save
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewFile(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white"
                  aria-label="Close Preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-4 flex items-center justify-center bg-black max-h-[75vh] overflow-auto">
              {previewFile.mimeType.startsWith('image/') ? (
                <img
                  src={previewFile.blobUrl}
                  alt={previewFile.name}
                  className="max-h-[68vh] w-auto object-contain rounded-lg"
                />
              ) : previewFile.mimeType.startsWith('video/') ? (
                <video
                  src={previewFile.blobUrl}
                  controls
                  autoPlay
                  className="max-h-[68vh] w-full rounded-lg"
                />
              ) : (
                <audio src={previewFile.blobUrl} controls autoPlay className="w-full" />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

interface ClipboardViewProps {
  clipboardHistory: ClipboardItem[];
  autoClipboardSync: boolean;
  onToggleAutoClipboard: () => void;
  onSendClipboard: (text: string) => Promise<void>;
  onSendClipboardImage?: (dataUrl: string, mimeType: string, caption?: string) => Promise<void>;
  onSendOpenUrl?: (url: string) => Promise<boolean>;
  onDeleteClipboardItem?: (id: string) => Promise<void>;
  onClearClipboard?: () => Promise<void>;
}

function readBlobAsResizedDataUrl(blob: Blob): Promise<{ dataUrl: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const maxSide = 1280;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('No canvas context'));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const mimeType = 'image/jpeg';
        resolve({ dataUrl: canvas.toDataURL(mimeType, 0.85), mimeType });
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Invalid image'));
    };
    img.src = url;
  });
}

export const ClipboardView: React.FC<ClipboardViewProps> = ({
  clipboardHistory,
  autoClipboardSync,
  onToggleAutoClipboard,
  onSendClipboard,
  onSendClipboardImage,
  onSendOpenUrl,
  onDeleteClipboardItem,
  onClearClipboard,
}) => {
  const [draft, setDraft] = useState('');
  const [urlDraft, setUrlDraft] = useState('');
  const [urlSentBanner, setUrlSentBanner] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);

  const visibleClipboard = clipboardHistory.filter((item) =>
    !searchQuery.trim()
      ? true
      : item.text.toLowerCase().includes(searchQuery.trim().toLowerCase())
  );

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1500);
    } catch {
      // Ignore permission error
    }
  };

  const handleCopyImage = async (dataUrl: string, id: string) => {
    try {
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      const pngBlob =
        blob.type === 'image/png'
          ? blob
          : await new Promise<Blob>((resolve) => {
              const img = new Image();
              img.onload = () => {
                const c = document.createElement('canvas');
                c.width = img.width;
                c.height = img.height;
                c.getContext('2d')?.drawImage(img, 0, 0);
                c.toBlob((b) => resolve(b || blob), 'image/png');
              };
              img.src = dataUrl;
            });
      await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': pngBlob })]);
      setCopiedId(id);
      setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1500);
    } catch {
      // Fallback: ignored if browser lacks ClipboardItem image write
    }
  };

  const handlePasteClipboard = async () => {
    try {
      if (navigator.clipboard?.read && onSendClipboardImage) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            const { dataUrl, mimeType } = await readBlobAsResizedDataUrl(blob);
            await onSendClipboardImage(dataUrl, mimeType, 'Pasted Screenshot');
            return;
          }
        }
      }
      const text = await navigator.clipboard.readText();
      if (text) await onSendClipboard(text);
    } catch {
      // Ignore permission error
    }
  };

  return (
    <div className="max-w-2xl w-full mx-auto space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-display font-semibold text-slate-900 dark:text-white">
            Remote Clipboard &amp; URL Handoff
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Instant encrypted text, screenshot, and link mirroring between laptop and phone.
          </p>
        </div>
        <button
          type="button"
          onClick={onToggleAutoClipboard}
          className={`px-3.5 py-2 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
            autoClipboardSync
              ? 'bg-teal-600/10 border-teal-500/50 text-teal-700 dark:text-teal-300'
              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 bg-white dark:bg-[#12191C]'
          }`}
        >
          {autoClipboardSync ? 'Auto-Sync Enabled' : 'Auto-Sync Off'}
        </button>
      </div>

      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-5 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void handlePasteClipboard()}
            className="w-full py-2.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium flex items-center justify-center gap-2 transition-colors"
          >
            <Clipboard className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            Push Clipboard Text / Image
          </button>
          {onSendClipboardImage && (
            <>
              <button
                type="button"
                onClick={() => imgInputRef.current?.click()}
                className="w-full py-2.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium flex items-center justify-center gap-2 transition-colors"
              >
                <ImageIcon className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                Send Image / Screenshot
              </button>
              <input
                ref={imgInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file && onSendClipboardImage) {
                    const { dataUrl, mimeType } = await readBlobAsResizedDataUrl(file);
                    await onSendClipboardImage(dataUrl, mimeType, file.name);
                  }
                  e.target.value = '';
                }}
              />
            </>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.trim()) return;
            onSendClipboard(draft.trim());
            setDraft('');
          }}
          className="flex items-center gap-2"
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={async (e) => {
              if (!onSendClipboardImage) return;
              const items = Array.from(e.clipboardData.items || []);
              const imgItem = items.find((it) => it.type.startsWith('image/'));
              if (imgItem) {
                const file = imgItem.getAsFile();
                if (file) {
                  e.preventDefault();
                  const { dataUrl, mimeType } = await readBlobAsResizedDataUrl(file);
                  await onSendClipboardImage(dataUrl, mimeType, 'Pasted Screenshot');
                }
              }
            }}
            placeholder="Type or paste text / Ctrl+V screenshot..."
            className="flex-1 px-3.5 py-2.5 text-sm rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
          />
          <button
            type="submit"
            className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" />
            Send
          </button>
        </form>

        {onSendOpenUrl && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!urlDraft.trim()) return;
              const ok = await onSendOpenUrl(urlDraft.trim());
              if (ok) {
                setUrlSentBanner(urlDraft.trim());
                setUrlDraft('');
                setTimeout(() => setUrlSentBanner(null), 2200);
              }
            }}
            className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800"
          >
            <input
              type="text"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              placeholder="Send link to open on phone (https://...)"
              className="flex-1 px-3 py-2 text-xs rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
            />
            <button
              type="submit"
              className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              {urlSentBanner ? 'Sent!' : 'Open on Phone'}
            </button>
          </form>
        )}
      </div>

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
            Clipboard History ({visibleClipboard.length})
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search clipboard..."
                className="w-40 pl-7 pr-2.5 py-1 text-[11px] rounded-lg bg-white dark:bg-[#12191C] border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
              />
            </div>
            {clipboardHistory.length > 0 && onClearClipboard && (
              <button
                type="button"
                onClick={() => void onClearClipboard()}
                className="text-xs text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 whitespace-nowrap"
              >
                Clear All
              </button>
            )}
          </div>
        </div>
        {visibleClipboard.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] py-10 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
            Copied text and screenshots from either device appear here.
          </div>
        ) : (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden">
            {visibleClipboard.map((item) => {
              const isUrl = /^https?:\/\/\S+$/i.test(item.text.trim());
              return (
                <div key={item.id} className="p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      {item.direction === 'inbound' ? 'From Phone' : 'From Laptop'} ·{' '}
                      {item.sourceDevice}
                    </span>
                    <span className="tabular-nums">{formatTime(item.timestamp)}</span>
                  </div>
                  {item.imageDataUrl ? (
                    <div className="rounded-xl overflow-hidden border border-slate-200/70 dark:border-slate-800 bg-slate-950 p-2 flex flex-col items-center gap-2">
                      <img
                        src={item.imageDataUrl}
                        alt={item.text}
                        className="max-h-56 w-auto object-contain rounded-lg"
                      />
                      <span className="text-[11px] text-slate-400">{item.text}</span>
                    </div>
                  ) : (
                    <p className="text-xs font-mono bg-slate-50 dark:bg-slate-900/70 p-3 rounded-xl border border-slate-200/70 dark:border-slate-800 break-words">
                      {item.text}
                    </p>
                  )}
                  <div className="flex justify-end items-center gap-3 text-xs">
                    {item.imageDataUrl ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleCopyImage(item.imageDataUrl!, item.id)}
                          className="text-slate-600 dark:text-slate-300 hover:text-teal-600 flex items-center gap-1"
                        >
                          {copiedId === item.id ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-teal-600" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              Copy Image
                            </>
                          )}
                        </button>
                        <a
                          href={item.imageDataUrl}
                          download={`clipboard-${item.timestamp}.jpg`}
                          className="text-teal-600 dark:text-teal-400 hover:underline flex items-center gap-1"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Save
                        </a>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => handleCopy(item.text, item.id)}
                          className="text-slate-600 dark:text-slate-300 hover:text-teal-600 flex items-center gap-1"
                        >
                          {copiedId === item.id ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-teal-600" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              Copy
                            </>
                          )}
                        </button>
                        {isUrl && onSendOpenUrl && (
                          <button
                            type="button"
                            onClick={() => void onSendOpenUrl(item.text.trim())}
                            className="text-teal-600 dark:text-teal-400 hover:underline flex items-center gap-1"
                          >
                            <ExternalLink className="w-3 h-3" />
                            Open on Phone
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onSendClipboard(item.text)}
                          className="text-teal-600 dark:text-teal-400 hover:underline"
                        >
                          Re-send
                        </button>
                      </>
                    )}
                    {onDeleteClipboardItem && (
                      <button
                        type="button"
                        onClick={() => void onDeleteClipboardItem(item.id)}
                        className="text-slate-400 hover:text-rose-500 flex items-center gap-1"
                        title="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

interface CallsAlertsViewProps {
  activeCall: ActiveCall | null;
  onCallAction: (
    action: 'answer' | 'decline' | 'decline_sms' | 'hangup' | 'mute' | 'speaker' | 'dtmf' | 'dial',
    extra?: { smsText?: string; digit?: string; number?: string; muted?: boolean; speakerOn?: boolean }
  ) => Promise<void>;
  notifications: NotificationItem[];
  onReplyNotification: (id: string, replyText: string) => Promise<void>;
  onDismissNotification: (id: string) => Promise<void>;
  onClearNotifications?: () => Promise<void>;
  activeSharingNotice?: {
    active: boolean;
    items: string[];
    targetDevice: string;
    message: string;
  } | null;
  notificationPermission?: DeviceNotificationPermission;
  onRequestDeviceNotifications?: () => Promise<DeviceNotificationPermission>;
}

export const CallsAlertsView: React.FC<CallsAlertsViewProps> = ({
  activeCall,
  onCallAction,
  notifications,
  onReplyNotification,
  onDismissNotification,
  onClearNotifications,
  activeSharingNotice = null,
  notificationPermission = 'default',
  onRequestDeviceNotifications,
}) => {
  const [dialNumber, setDialNumber] = useState('');
  const [showDtmf, setShowDtmf] = useState(false);
  const [quickSmsOpen, setQuickSmsOpen] = useState(false);
  const [callElapsedSec, setCallElapsedSec] = useState(0);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [notifSearch, setNotifSearch] = useState('');

  useEffect(() => {
    if (!activeCall || activeCall.status !== 'active' || !activeCall.startedAt) {
      setCallElapsedSec(0);
      return;
    }
    const update = () => {
      setCallElapsedSec(Math.floor((Date.now() - activeCall.startedAt!) / 1000));
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [activeCall]);

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60).toString().padStart(2, '0');
    const s = (secs % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const activeNotifs = notifications.filter((n) => {
    const q = notifSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      n.app.toLowerCase().includes(q) ||
      n.sender.toLowerCase().includes(q) ||
      n.message.toLowerCase().includes(q)
    );
  });

  return (
    <div className="max-w-2xl w-full mx-auto space-y-6">
      <div>
        <h1 className="text-xl font-display font-semibold text-slate-900 dark:text-white">
          Calls &amp; Notifications
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
          Answer calls and reply to phone notifications directly from your laptop.
        </p>
      </div>

      {/* Calls Card */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Phone Calls</h2>
        </div>

        {activeCall ? (
          <div className="space-y-3">
            <div>
              <div className="text-xs text-teal-600 dark:text-teal-400 flex items-center gap-1.5">
                <PhoneIncoming className="w-3.5 h-3.5" />
                <span>
                  {activeCall.status === 'ringing' ? 'Incoming Call' : 'Active Call · Laptop Audio'}
                </span>
              </div>
              <div className="text-lg font-semibold text-slate-900 dark:text-white mt-0.5">
                {activeCall.callerName}
              </div>
              <div className="text-xs font-mono text-slate-500 tabular-nums">
                {activeCall.callerNumber}
                {activeCall.status === 'active' && ` · ${formatTimer(callElapsedSec)}`}
              </div>
            </div>

            {activeCall.status === 'ringing' ? (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => onCallAction('answer')}
                    className="py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium flex items-center justify-center gap-1.5"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    Answer
                  </button>
                  <button
                    type="button"
                    onClick={() => onCallAction('decline')}
                    className="py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium flex items-center justify-center gap-1.5"
                  >
                    <PhoneOff className="w-3.5 h-3.5" />
                    Decline
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setQuickSmsOpen((v) => !v)}
                  className="w-full py-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Decline with Quick Message
                </button>
                {quickSmsOpen && (
                  <div className="space-y-1.5">
                    {[
                      "I'm in a meeting, I'll call you back shortly.",
                      'At my desk — message me instead?',
                    ].map((sms) => (
                      <button
                        key={sms}
                        type="button"
                        onClick={() => {
                          setQuickSmsOpen(false);
                          onCallAction('decline_sms', { smsText: sms });
                        }}
                        className="w-full text-left px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs hover:border-teal-500"
                      >
                        {sms}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => onCallAction('mute', { muted: !activeCall.muted })}
                    className="py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center justify-center gap-1.5"
                  >
                    {activeCall.muted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                    {activeCall.muted ? 'Muted' : 'Mute'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onCallAction('speaker', { speakerOn: !activeCall.speakerOn })}
                    className="py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center justify-center gap-1.5"
                  >
                    {activeCall.speakerOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                    Speaker
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDtmf((v) => !v)}
                    className="py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center justify-center gap-1.5"
                  >
                    <Hash className="w-3.5 h-3.5" />
                    Keypad
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => onCallAction('hangup')}
                  className="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium flex items-center justify-center gap-1.5"
                >
                  <PhoneOff className="w-3.5 h-3.5" />
                  End Call
                </button>
              </div>
            )}
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!dialNumber.trim()) return;
              onCallAction('dial', { number: dialNumber.trim() });
              setDialNumber('');
            }}
            className="flex items-center gap-2"
          >
            <input
              type="tel"
              value={dialNumber}
              onChange={(e) => setDialNumber(e.target.value)}
              placeholder="Enter phone number to dial..."
              className="flex-1 px-3.5 py-2.5 text-sm font-mono rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
            />
            <button
              type="button"
              onClick={() => setShowDtmf((v) => !v)}
              className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800"
              aria-label="Toggle Keypad"
            >
              <Hash className="w-4 h-4" />
            </button>
            <button
              type="submit"
              className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
            >
              <PhoneCall className="w-3.5 h-3.5" />
              Call
            </button>
          </form>
        )}

        {showDtmf && (
          <div className="grid grid-cols-3 gap-2 pt-2">
            {DTMF_KEYS.map((digit) => (
              <button
                key={digit}
                type="button"
                onClick={() => {
                  playDtmfTone(digit);
                  if (activeCall) onCallAction('dtmf', { digit });
                  else setDialNumber((p) => p + digit);
                }}
                className="py-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-sm font-medium hover:border-teal-500"
              >
                {digit}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Notifications Card */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Notifications ({activeNotifs.length + (activeSharingNotice ? 1 : 0)})
          </h2>
          <div className="flex items-center gap-2.5">
            {notifications.length > 0 && (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={notifSearch}
                  onChange={(e) => setNotifSearch(e.target.value)}
                  placeholder="Filter alerts..."
                  className="w-36 pl-7 pr-2.5 py-1 text-[11px] rounded-lg bg-white dark:bg-[#12191C] border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
                />
              </div>
            )}
            {notificationPermission === 'default' && onRequestDeviceNotifications && (
              <button
                type="button"
                onClick={() => void onRequestDeviceNotifications()}
                className="text-xs font-medium text-teal-600 dark:text-teal-400 hover:underline flex items-center gap-1"
              >
                <Bell className="w-3.5 h-3.5" />
                Enable Device Alerts
              </button>
            )}
            {notifications.length > 0 && onClearNotifications && (
              <button
                type="button"
                onClick={() => void onClearNotifications()}
                className="text-xs text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 whitespace-nowrap"
              >
                Clear All
              </button>
            )}
          </div>
        </div>

        {/* Persistent Active Data Sharing Notice (kept visible whenever sharing anything) */}
        {activeSharingNotice && (
          <div className="rounded-2xl border border-teal-500/40 bg-teal-500/10 p-4 flex items-center gap-3 text-xs text-teal-900 dark:text-teal-100">
            <ShieldCheck className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold">Live Data Sharing Active</div>
              <div className="mt-0.5 opacity-90">{activeSharingNotice.message}</div>
            </div>
          </div>
        )}

        {activeNotifs.length === 0 && !activeSharingNotice ? (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] py-10 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No live notifications yet. Real phone notifications appear automatically when Notification Access is enabled in the LocalDesk Android app.
          </div>
        ) : activeNotifs.length > 0 ? (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden">
            {activeNotifs.map((n) => (
              <div key={n.id} className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-medium text-slate-800 dark:text-slate-200">{n.app}</span> ·{' '}
                      {n.sender} · {formatTime(n.timestamp)}
                    </div>
                    <p className="text-sm text-slate-900 dark:text-white mt-1">{n.message}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDismissNotification(n.id)}
                    className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    aria-label="Dismiss"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {n.repliedText ? (
                  <div className="text-xs text-teal-600 dark:text-teal-400">
                    Replied: {n.repliedText}
                  </div>
                ) : (
                  n.canReply && (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {['On my way', 'In a meeting', 'Got it!'].map((chip) => (
                          <button
                            key={chip}
                            type="button"
                            onClick={() => void onReplyNotification(n.id, chip)}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-[11px] text-slate-700 dark:text-slate-300"
                          >
                            {chip}
                          </button>
                        ))}
                      </div>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const text = replyDrafts[n.id]?.trim();
                          if (!text) return;
                          onReplyNotification(n.id, text);
                          setReplyDrafts((prev) => ({ ...prev, [n.id]: '' }));
                        }}
                        className="flex items-center gap-2"
                      >
                        <input
                          type="text"
                          value={replyDrafts[n.id] ?? ''}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({ ...prev, [n.id]: e.target.value }))
                          }
                          placeholder="Reply from laptop..."
                          className="flex-1 px-3 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
                        />
                        <button
                          type="submit"
                          className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium"
                        >
                          Reply
                        </button>
                      </form>
                    </div>
                  )
                )}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
};
