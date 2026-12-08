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
    ['deriveKey']
  );

  const publicKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  return {
    publicKey: keyPair.publicKey,
    privateKey: keyPair.privateKey,
    publicKeyJwk,
  };
}

export async function deriveSharedAesKey(
  localPrivateKey: CryptoKey,
  remotePublicKeyJwk: JsonWebKey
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

  return crypto.subtle.deriveKey(
    {
      name: 'ECDH',
      public: remotePublicKey,
    },
    localPrivateKey,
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
  payload: unknown
): Promise<EncryptedEnvelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertextBuf = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
    },
    aesKey,
    encoded
  );

  return {
    id: crypto.randomUUID(),
    iv: arrayBufferToBase64(iv),
    ciphertext: arrayBufferToBase64(ciphertextBuf),
    sentAt: Date.now(),
  };
}

export async function decryptJsonPayload<T>(
  aesKey: CryptoKey,
  envelope: EncryptedEnvelope
): Promise<T> {
  const iv = base64ToUint8Array(envelope.iv);
  const ciphertext = base64ToUint8Array(envelope.ciphertext);
  const plaintextBuf = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: iv as BufferSource,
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
    { name: 'AES-GCM', iv },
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
  const bytes = new Uint8Array(frameBuffer);
  const view = new DataView(frameBuffer);
  const headerLen = view.getUint32(0, false);
  const headerJson = new TextDecoder().decode(bytes.subarray(4, 4 + headerLen));
  const { transferId, index } = JSON.parse(headerJson) as { transferId: string; index: number };
  const ivStart = 4 + headerLen;
  const iv = bytes.subarray(ivStart, ivStart + 12);
  const cipher = bytes.subarray(ivStart + 12);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    aesKey,
    cipher as BufferSource
  );
  return { transferId, index, chunk: new Uint8Array(plainBuf) };
}
