import { io, Socket } from 'socket.io-client';
import { E2EEManager } from '../../crypto/e2eeManager';

interface Received {
  event: string;
  data: any;
}

interface Waiter {
  matches: (received: Received) => boolean;
  resolve: (data: any) => void;
}

export class Phone {
  readonly received: Received[] = [];
  private socket: Socket | null = null;
  private waiters: Waiter[] = [];

  private constructor(readonly id: string, private url: string, private cliId: string, private crypto: E2EEManager) {}

  static async create(id: string, url: string, cliId: string): Promise<Phone> {
    const crypto = new E2EEManager(id);
    await crypto.initialize();
    return new Phone(id, url, cliId, crypto);
  }

  async connect(): Promise<void> {
    const socket = io(this.url, { auth: { clientType: 'mobile', mobileDeviceId: this.id }, transports: ['websocket'], forceNew: true });
    this.socket = socket;
    const secured = new Promise<void>((resolve) => {
      socket.on('encrypted_key_exchange_init', (init) => {
        socket.emit('encrypted_key_exchange_ack', this.crypto.handleKeyExchangeInit(init));
        resolve();
      });
    });
    socket.on('encrypted_message', (message) => {
      const { _event, _data } = JSON.parse(this.crypto.decryptMessage(message, message.senderDeviceId));
      this.record({ event: _event, data: _data });
    });
    socket.onAny((event, data) => {
      if (!event.startsWith('encrypted_')) this.record({ event: `plaintext:${event}`, data });
    });
    await secured;
  }

  disconnect(): void {
    this.socket?.disconnect();
  }

  send(event: string, data: Record<string, unknown>): void {
    this.socket!.emit('encrypted_message', this.crypto.encryptMessage(JSON.stringify({ _event: event, _data: data }), this.cliId, 'phone'));
  }

  waitFor(event: string, matches: (data: any) => boolean = () => true, options: { from?: number; timeout?: number } = {}): Promise<any> {
    const test = (received: Received) => received.event === event && matches(received.data);
    const seen = this.received.slice(options.from ?? 0).find(test);
    if (seen) return Promise.resolve(seen.data);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const recent = this.received.slice(-12).map((item) => `${item.event} ${JSON.stringify(item.data).slice(0, 160)}`).join('\n  ');
        reject(new Error(`Timed out waiting for ${event}. Recent events:\n  ${recent}`));
      }, options.timeout ?? 20_000);
      this.waiters.push({ matches: test, resolve: (data) => { clearTimeout(timer); resolve(data); } });
    });
  }

  private record(received: Received): void {
    this.received.push(received);
    this.waiters = this.waiters.filter((waiter) => {
      if (!waiter.matches(received)) return true;
      waiter.resolve(received.data);
      return false;
    });
  }
}
