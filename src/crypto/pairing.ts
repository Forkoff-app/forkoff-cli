import * as crypto from 'crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function createPairingSecret(): string {
  return Array.from(crypto.randomBytes(16), (byte) => ALPHABET[byte % ALPHABET.length]).join('');
}

export function pairingProof(secret: string, senderId: string, recipientId: string, identityKey: string, ephemeralKey: string): string {
  const message = JSON.stringify(['forkoff-pair-v1', senderId, recipientId, identityKey, ephemeralKey]);
  return crypto.createHmac('sha256', secret).update(message).digest('base64');
}

export function sameProof(expected: string, presented: unknown): boolean {
  if (typeof presented !== 'string') return false;
  const [a, b] = [Buffer.from(expected), Buffer.from(presented)];
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
