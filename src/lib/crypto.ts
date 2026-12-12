import { EncryptedEnvelope } from '../types/bridge';

function arrayBufferToBase64(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export { arrayBufferToBase64, base64ToUint8Array };

export async function generateSessionKeyPair(): Promise<{
  publicKey: CryptoKey;
  privateKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
}> {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'ECDH',
      namedCurve: 'P-256',
    },
    true,
    ['deriveBits']
  );

  const publicKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  return {
    publicKey: keyPair.publicKey,
    privateKey: keyPair.privateKey,
    publicKeyJwk,
  };
}

export async function computeRoomAuthProof(
  roomCode: string,
  sessionToken: string
): Promise<string> {
  const normalizedCode = roomCode.trim().toUpperCase();
  const normalizedToken = sessionToken.trim();
  const secretMaterial = normalizedToken || normalizedCode;
  const raw = new TextEncoder().encode(`room-auth:v1:${normalizedCode}:${secretMaterial}`);
  return sha256Hex(raw.buffer);
}

export async function deriveSharedAesKey(
  localPrivateKey: CryptoKey,
  remotePublicKeyJwk: JsonWebKey,
  roomCode = '',
  peerAId = '',
  peerBId = ''
): Promise<CryptoKey> {
  const remotePublicKey = await crypto.subtle.importKey(
    'jwk',
    remotePublicKeyJwk,
    {
      name: 'ECDH',
      namedCurve: 'P-256',
    },
    false,
    []
  );

  const sharedBits = await crypto.subtle.deriveBits(
    {
      name: 'ECDH',
      public: remotePublicKey,
    },
    localPrivateKey,
    256
  );

  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const normalizedRoom = roomCode.trim().toUpperCase();
  const saltInput = new TextEncoder().encode(`localdesk-hkdf-salt:${normalizedRoom}`);
  const saltDigest = await crypto.subtle.digest('SHA-256', saltInput);
  const sortedPeers = [peerAId.trim(), peerBId.trim()].sort().join('|');
  const infoBytes = new TextEncoder().encode(
    `localdesk-e2ee-v2|${normalizedRoom}|${sortedPeers}`
  );

  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: saltDigest,
      info: infoBytes,
    },
    hkdfKey,
    {
      name: 'AES-GCM',
      length: 256,
    },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function computeSessionFingerprint(
  jwkA: JsonWebKey,
  jwkB: JsonWebKey
): Promise<string> {
  const pair = [
    `${jwkA.x ?? ''}:${jwkA.y ?? ''}`,
    `${jwkB.x ?? ''}:${jwkB.y ?? ''}`,
  ].sort();
  const raw = new TextEncoder().encode(pair.join('|'));
  const digest = await crypto.subtle.digest('SHA-256', raw);
  const bytes = new Uint8Array(digest);
  const groups: string[] = [];
  for (let i = 0; i < 8; i += 2) {
    groups.push(
      bytes[i].toString(16).padStart(2, '0').toUpperCase() +
        bytes[i + 1].toString(16).padStart(2, '0').toUpperCase()
    );
  }
  return groups.join(' · ');
}

export async function encryptJsonPayload(
  aesKey: CryptoKey,
  payload: unknown,
  context: { roomCode?: string; seq?: number } = {}
): Promise<EncryptedEnvelope> {
  const id = crypto.randomUUID();
  const sentAt = Date.now();
  const seq = typeof context.seq === 'number' ? context.seq : 0;
  const roomTag = (context.roomCode || '').trim().toUpperCase();
  const aad = `json|${roomTag}|${id}|${sentAt}|${seq}`;
  const aadBytes = new TextEncoder().encode(aad);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertextBuf = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: aadBytes as BufferSource,
    },
    aesKey,
    encoded
  );

  return {
    id,
    iv: arrayBufferToBase64(iv),
    ciphertext: arrayBufferToBase64(ciphertextBuf),
    sentAt,
    seq,
    aad,
  };
}

export async function decryptJsonPayload<T>(
  aesKey: CryptoKey,
  envelope: EncryptedEnvelope,
  expectedRoomCode = ''
): Promise<T> {
  if (!envelope?.iv || !envelope?.ciphertext || !envelope?.aad) {
    throw new Error('Missing encrypted envelope integrity metadata');
  }
  const normalizedRoom = expectedRoomCode.trim().toUpperCase();
  if (normalizedRoom) {
    const expectedPrefix = `json|${normalizedRoom}|${envelope.id}|${envelope.sentAt}|`;
    if (!envelope.aad.startsWith(expectedPrefix)) {
      throw new Error('Envelope AAD context mismatch');
    }
  }
  const iv = base64ToUint8Array(envelope.iv);
  const ciphertext = base64ToUint8Array(envelope.ciphertext);
  const aadBytes = new TextEncoder().encode(envelope.aad);
  const plaintextBuf = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: iv as BufferSource,
      additionalData: aadBytes as BufferSource,
    },
    aesKey,
    ciphertext as BufferSource
  );
  const decoded = new TextDecoder().decode(plaintextBuf);
  return JSON.parse(decoded) as T;
}

export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function encryptBinaryFileFrame(
  aesKey: CryptoKey,
  transferId: string,
  index: number,
  chunk: Uint8Array
): Promise<ArrayBuffer> {
  const headerBytes = new TextEncoder().encode(JSON.stringify({ transferId, index }));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: headerBytes as BufferSource,
    },
    aesKey,
    chunk as BufferSource
  );
  const cipherBytes = new Uint8Array(cipherBuf);
  const totalLen = 4 + headerBytes.length + 12 + cipherBytes.length;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, headerBytes.length, false);
  out.set(headerBytes, 4);
  out.set(iv, 4 + headerBytes.length);
  out.set(cipherBytes, 4 + headerBytes.length + 12);
  return out.buffer;
}

export async function decryptBinaryFileFrame(
  aesKey: CryptoKey,
  frameBuffer: ArrayBuffer
): Promise<{ transferId: string; index: number; chunk: Uint8Array }> {
  if (frameBuffer.byteLength < 20) {
    throw new Error('Truncated binary frame');
  }
  const bytes = new Uint8Array(frameBuffer);
  const view = new DataView(frameBuffer);
  const headerLen = view.getUint32(0, false);
  if (headerLen === 0 || headerLen > 2048 || 4 + headerLen + 12 >= bytes.length) {
    throw new Error('Malformed binary frame header');
  }
  const headerBytes = bytes.subarray(4, 4 + headerLen);
  const headerJson = new TextDecoder().decode(headerBytes);
  const { transferId, index } = JSON.parse(headerJson) as { transferId: string; index: number };
  const ivStart = 4 + headerLen;
  const iv = bytes.subarray(ivStart, ivStart + 12);
  const cipher = bytes.subarray(ivStart + 12);
  const plainBuf = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: iv as BufferSource,
      additionalData: headerBytes as BufferSource,
    },
    aesKey,
    cipher as BufferSource
  );
  return { transferId, index, chunk: new Uint8Array(plainBuf) };
}
