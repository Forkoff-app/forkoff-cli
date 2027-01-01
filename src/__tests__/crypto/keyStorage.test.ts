import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  deleteStoredSessions,
  storePrivateKey,
  getPrivateKey,
  deletePrivateKey,
} from '../../crypto/keyStorage';

// Mock keytar to avoid actual OS keychain operations during tests
jest.mock('keytar', () => ({
  setPassword: jest.fn(),
  getPassword: jest.fn(),
  deletePassword: jest.fn(),
}));

import * as keytar from 'keytar';

describe('CLI Key Storage', () => {
  const mockKeytar = keytar as jest.Mocked<typeof keytar>;

  beforeEach(() => {
    jest.clearAllMocks();
    // Clear session keys between tests
  });

  describe('OS Keychain Operations', () => {
    it('stores private key in OS keychain', async () => {
      const deviceId = 'device-123';
      const privateKey = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';

      mockKeytar.setPassword.mockResolvedValue();

      await storePrivateKey(deviceId, privateKey);

      expect(mockKeytar.setPassword).toHaveBeenCalledWith(
        'forkoff-cli',
        `e2ee-private-key-${deviceId}`,
        privateKey
      );
    });

    it('retrieves private key from OS keychain', async () => {
      const deviceId = 'device-123';
      const privateKey = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';

      mockKeytar.getPassword.mockResolvedValue(privateKey);

      const result = await getPrivateKey(deviceId);

      expect(result).toBe(privateKey);
      expect(mockKeytar.getPassword).toHaveBeenCalledWith(
        'forkoff-cli',
        `e2ee-private-key-${deviceId}`
      );
    });

    it('returns null when no key exists', async () => {
      const deviceId = 'device-123';

      mockKeytar.getPassword.mockResolvedValue(null);

      const result = await getPrivateKey(deviceId);

      expect(result).toBeNull();
    });

    it('deletes keys from keychain', async () => {
      const deviceId = 'device-123';

      mockKeytar.deletePassword.mockResolvedValue(true);

      await deletePrivateKey(deviceId);

      expect(mockKeytar.deletePassword).toHaveBeenCalledWith(
        'forkoff-cli',
        `e2ee-private-key-${deviceId}`
      );
    });

    it('handles keychain errors gracefully', async () => {
      const deviceId = 'device-123';

      mockKeytar.getPassword.mockRejectedValue(new Error('Keychain access denied'));

      // Should not throw, should return null
      const result = await getPrivateKey(deviceId);

      expect(result).toBeNull();
    });
  });

  it('deletes session keys left behind by 1.x', () => {
    const folder = path.join(os.homedir(), '.forkoff-cli', 'sessions');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'cli-phone.json'), 'old');
    deleteStoredSessions();
    expect(fs.existsSync(folder)).toBe(false);
  });
});
