import { CliUnderTest } from './cli';
import { LIVE } from './claude-shim';
import { Phone } from './phone';

jest.mock('keytar', () => ({ getPassword: async () => null, setPassword: async () => undefined, deletePassword: async () => true }));
jest.setTimeout(60_000);

(LIVE ? describe.skip : describe)('local pairing', () => {
  const cli = new CliUnderTest();
  const phones: Phone[] = [];
  const connect = async (id: string, secured = false) => {
    const phone = await Phone.create(id, cli.url, cli.deviceId);
    phones.push(phone);
    await phone.connect({ secured });
    return phone;
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 2_500));

  beforeEach(() => cli.start());
  afterEach(async () => {
    phones.splice(0).forEach((phone) => phone.disconnect());
    await cli.stop();
  });

  it('ignores a phone that never sent the code, then pairs the right one', async () => {
    const stranger = await connect('stranger-phone');
    for (const event of ['encrypted_key_exchange_init', 'encrypted_key_exchange_ack', 'encrypted_message']) {
      stranger.sendRaw(event, null);
      stranger.sendRaw(event, {});
    }
    stranger.sendRaw('user_message', { sessionKey: 's', message: 'hello', directory: cli.project });
    await settle();
    expect(stranger.received).toEqual([]);

    const phone = await connect('owner-phone');
    await phone.pair(cli.pairingCode);
    phone.sendRaw('encrypted_message', null);
    phone.sendRaw('user_message', { sessionKey: 's', message: 'plaintext', directory: cli.project });
    await settle();
    expect(cli.runs()).toEqual([]);

    await connect('another-stranger');
    phone.send('claude_resume_session', { sessionKey: 'mine', terminalSessionId: 'mine', directory: cli.project });
    await phone.waitFor('claude_session_event', (data) => data.sessionKey === 'mine' && data.event.type === 'ready');
    phone.disconnect();
    await phone.connect();
  });

  it('stops when the phone has the right code but the wrong secret', async () => {
    const phone = await connect('guessing-phone');
    phone.sendRaw('pair_device', { pairingCode: cli.pairingCode.slice(0, 8), mobileDeviceId: 'guessing-phone' });
    await phone.waitFor('refused');
    await cli.exited();
    expect(cli.output).toContain('did not confirm the whole code');
    expect(cli.output).not.toContain('paired successfully');
  });

  it('stops and forgets the phone when it unpairs', async () => {
    const phone = await connect('leaving-phone');
    await phone.pair(cli.pairingCode);
    await cli.online();
    expect(cli.savedConfig().pairedPhones).toEqual(['leaving-phone']);
    phone.sendRaw('unpair_device', { deviceId: cli.deviceId });
    await cli.exited();
    expect(cli.output).toContain('no longer paired with a phone');
    expect(cli.savedConfig()).toMatchObject({ pairedPhones: [], pairedAt: null });
  });

  it('offers models and counts new sessions however they are started', async () => {
    const phone = await connect('counting-phone');
    await phone.pair(cli.pairingCode);
    await cli.online();
    for (const [event, id] of [['claude_start_session', 'started'], ['claude_resume_session', 'resumed'], ['claude_resume_session', 'resumed']]) {
      const from = phone.received.length;
      phone.send(event, { sessionKey: id, terminalSessionId: id, directory: cli.project });
      await phone.waitFor('claude_session_event', (data) => data.sessionKey === id && data.event.type === 'ready', { from });
      await phone.waitFor('claude_session_options', (data) => data.sessionKey === id && data.models.length > 0);
    }
    const from = phone.received.length;
    phone.send('usage_stats_request', {});
    const stats = await phone.waitFor('usage_stats_sync', () => true, { from });
    expect(JSON.stringify(stats)).toMatch(/"totalSessionCount":2\b/);
  });

  it('stops accepting the code after five wrong guesses', async () => {
    const guesser = await connect('guessing-phone');
    for (let guess = 0; guess < 5; guess++) guesser.sendRaw('pair_device', { pairingCode: `WRONG${guess}` });
    guesser.sendRaw('pair_device', { pairingCode: cli.pairingCode.split('-')[0] });
    await settle();
    expect(guesser.received.map(({ event }) => event)).toEqual(Array(6).fill('plaintext:pair_device_reject'));
  });
});
