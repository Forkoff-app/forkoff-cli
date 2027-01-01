/**
 * E2EE Crypto Module - Barrel Export
 */
export { generateKeyPair } from './keyGeneration';
export { computeSharedKey, deriveSessionKeys } from './keyExchange';
export { encrypt, decrypt } from './encryption';
export { storePrivateKey, getPrivateKey } from './keyStorage';
export { E2EEManager } from './e2eeManager';
export type {
  E2EEKeyPair,
  EncryptedPayload,
  EncryptedMessage,
  KeyExchangeInit,
  KeyExchangeAck,
  E2EESessionStatus,
} from './types';
