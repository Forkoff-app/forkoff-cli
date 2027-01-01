/**
 * Tests for WebSocketClient with embedded relay server
 *
 * Verifies:
 * - Server starts and listens on specified port
 * - Mobile connections are accepted/rejected based on auth
 * - Events are forwarded from server to WebSocketClient EventEmitter
 * - isConnected reflects mobile connection state
 * - Pairing code validation works in-process
 * - Heartbeat sent to connected mobile
 * - Device registration required before starting server
 */

// Mock the server module
const mockServer = {
  start: jest.fn().mockResolvedValue(undefined),
  stop: jest.fn().mockResolvedValue(undefined),
  setPairingCode: jest.fn(),
  emitToMobile: jest.fn(),
  hasMobileConnection: jest.fn().mockReturnValue(false),
  getMobileDeviceId: jest.fn().mockReturnValue(null),
  on: jest.fn(),
  removeAllListeners: jest.fn(),
};

jest.mock('../server', () => ({
  EmbeddedRelayServer: jest.fn(() => mockServer),
}));

jest.mock('../config', () => ({
  config: {
    deviceId: 'test-device-id',
    deviceName: 'test-device',
    relayPort: 3000,
  },
}));

// Mock E2EE to avoid real crypto
jest.mock('../crypto/e2eeManager', () => ({
  E2EEManager: jest.fn(() => ({
    initialize: jest.fn().mockResolvedValue(undefined),
    setPairingSecret: jest.fn(),
    hasSessionKey: jest.fn().mockReturnValue(false),
    cleanup: jest.fn(),
  })),
}));

import { WebSocketClient } from '../websocket';

describe('WebSocketClient - Embedded Server Mode', () => {
  let wsClient: WebSocketClient;

  beforeEach(() => {
    jest.clearAllMocks();
    wsClient = new WebSocketClient();
    // Prevent unhandled 'error' event throws
    wsClient.on('error', () => {});
  });

  afterEach(() => {
    wsClient.disconnect();
  });

  describe('Server startup', () => {
    it('should start the embedded relay server on specified port', async () => {
      await wsClient.startServer(3000);
      expect(mockServer.start).toHaveBeenCalled();
    });

    it('should reject if no deviceId is configured', async () => {
      const configModule = jest.requireMock('../config');
      const originalDeviceId = configModule.config.deviceId;
      configModule.config.deviceId = '';

      const freshClient = new WebSocketClient();
      await expect(freshClient.startServer(3000)).rejects.toThrow('Device not registered');

      configModule.config.deviceId = originalDeviceId;
    });
  });

  describe('Pairing code', () => {
    it('should set pairing code on server', async () => {
      await wsClient.startServer(3000);
      wsClient.setPairingCode('ABC12345', 'SECRET');
      expect(mockServer.setPairingCode).toHaveBeenCalledWith('ABC12345');
    });
  });

  describe('Unpairing and expiry', () => {
    const { config } = jest.requireMock('../config');
    const fire = (event: string, data: unknown) => mockServer.on.mock.calls.filter(([name]) => name === event).forEach(([, listener]) => listener(data));
    const open = async (phones: string[]) => {
      const refused: string[] = [];
      wsClient.on('refused', (message) => refused.push(message));
      config.pairedPhones = phones;
      config.pairedAt = 'before';
      await wsClient.startServer(3000);
      return refused;
    };

    it('stops once the last phone has unpaired', async () => {
      const refused = await open([]);
      fire('mobile_disconnected', { reason: 'unpaired' });
      expect(refused).toEqual([expect.stringContaining('no longer paired')]);
      expect(config.pairedAt).toBeNull();
    });

    it('keeps running for another paired phone', async () => {
      const refused = await open(['second-phone']);
      fire('mobile_disconnected', { reason: 'unpaired' });
      expect(refused).toEqual([]);
      expect(config.pairedAt).toBe('before');
    });

    it('keeps an open code usable when the old phone unpairs, until the code expires', async () => {
      jest.useFakeTimers();
      try {
        const refused = await open([]);
        wsClient.setPairingCode('ABCD1234', 'secret');
        fire('mobile_disconnected', { reason: 'unpaired' });
        expect(refused).toEqual([]);
        jest.advanceTimersByTime(10 * 60 * 1000);
        expect(refused).toEqual([expect.stringContaining('expired')]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('does not call a used code expired', async () => {
      jest.useFakeTimers();
      try {
        const refused = await open([]);
        wsClient.setPairingCode('ABCD1234', 'secret');
        fire('pair_device', { mobileDeviceId: 'phone' });
        jest.advanceTimersByTime(10 * 60 * 1000);
        expect(refused).toEqual([]);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('isConnected', () => {
    it('should return false when no mobile is connected', async () => {
      await wsClient.startServer(3000);
      mockServer.hasMobileConnection.mockReturnValue(false);
      expect(wsClient.isConnected).toBe(false);
    });

    it('should return true when mobile is connected', async () => {
      await wsClient.startServer(3000);
      mockServer.hasMobileConnection.mockReturnValue(true);
      expect(wsClient.isConnected).toBe(true);
    });

    it('should return false when server is not started', () => {
      expect(wsClient.isConnected).toBe(false);
    });
  });

  describe('Emit to mobile', () => {
    it('should never send sensitive events in plaintext', async () => {
      await wsClient.startServer(3000);
      wsClient.sendToolStatusUpdate('claude_code', 'active');
      expect(mockServer.emitToMobile).not.toHaveBeenCalledWith('tool_status_update', expect.anything());
    });

    it('should send heartbeat to mobile', async () => {
      await wsClient.startServer(3000);
      wsClient.sendHeartbeat('online');
      expect(mockServer.emitToMobile).toHaveBeenCalledWith('device_status', {
        status: 'online',
        deviceId: 'test-device-id',
      });
    });
  });

  describe('Disconnect', () => {
    it('should stop the server on disconnect', async () => {
      await wsClient.startServer(3000);
      wsClient.disconnect();
      expect(mockServer.stop).toHaveBeenCalled();
    });
  });
});
