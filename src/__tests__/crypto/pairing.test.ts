import { E2EEManager } from '../../crypto/e2eeManager';
import { removeTrustedPeerKey } from '../../crypto/keyStorage';
import { createPairingSecret, pairingProof } from '../../crypto/pairing';

jest.mock('keytar', () => ({ getPassword: async () => null, setPassword: async () => undefined, deletePassword: async () => true }));

describe('pairing proof', () => {
  const create = async (id: string, secret?: string) => {
    removeTrustedPeerKey(id);
    const manager = new E2EEManager(id);
    await manager.initialize();
    if (secret) manager.setPairingSecret(secret);
    return manager;
  };
  const exchange = (from: E2EEManager, to: E2EEManager, toId: string) => from.handleKeyExchangeAck(to.handleKeyExchangeInit(from.createKeyExchangeInit(toId)));

  it('matches the documented example', () => {
    expect(pairingProof('ABCDEFGHIJKLMNOP', 'computer', 'phone', 'identity', 'ephemeral')).toBe('EMKZ47ChoAvi83PtnDSGsMfnXsQDpUZ7AOREmBw2Mwg=');
    expect(createPairingSecret()).toMatch(/^[A-Z2-7]{16}$/);
  });

  it('pairs with the secret and reconnects without it', async () => {
    const [cli, phone] = [await create('pair-cli', 'right'), await create('pair-phone', 'right')];
    exchange(cli, phone, 'pair-phone');
    phone.setPairingSecret(null);
    exchange(cli, phone, 'pair-phone');
    expect(phone.decryptMessage(cli.encryptMessage('hi', 'pair-phone', 's'), 'pair-cli')).toBe('hi');
  });

  it('refuses a relay posing as the computer or as the phone', async () => {
    const [cli, phone] = [await create('mitm-cli', 'right'), await create('mitm-phone', 'right')];
    const [fakeCli, fakePhone] = [new E2EEManager('mitm-cli'), new E2EEManager('mitm-phone')];
    await Promise.all([fakeCli.initialize(), fakePhone.initialize()]);
    const real = cli.createKeyExchangeInit('mitm-phone');

    const posing = fakeCli.createKeyExchangeInit('mitm-phone');
    expect(() => phone.handleKeyExchangeInit(posing)).toThrow('not paired');
    expect(() => phone.handleKeyExchangeInit({ ...posing, pairingProof: real.pairingProof })).toThrow('not paired');

    fakePhone.setPairingSecret('guess');
    const fakeAck = fakePhone.createKeyExchangeInit('mitm-cli');
    expect(() => cli.handleKeyExchangeAck({ ...fakeAck, recipientDeviceId: 'mitm-cli' })).toThrow('not paired');
    expect(() => cli.handleKeyExchangeInit(fakeAck)).toThrow('not paired');

    cli.handleKeyExchangeAck(phone.handleKeyExchangeInit(real));
    expect(cli.hasSessionKey('mitm-phone')).toBe(true);
  });

  it('refuses unknown devices when nobody is pairing', async () => {
    const [cli, stranger] = [await create('idle-cli'), await create('idle-stranger', 'guess')];
    expect(() => cli.handleKeyExchangeInit(stranger.createKeyExchangeInit('idle-cli'))).toThrow('not paired');
  });

  it('accepts a new key from a known phone only with the secret', async () => {
    const [cli, phone] = [await create('re-cli', 'one'), await create('re-phone', 'one')];
    exchange(cli, phone, 're-phone');
    const reinstalled = new E2EEManager('re-phone');
    await reinstalled.initialize();
    expect(() => exchange(cli, reinstalled, 're-phone')).toThrow('MISMATCH');
    cli.setPairingSecret('two');
    reinstalled.setPairingSecret('two');
    exchange(cli, reinstalled, 're-phone');
  });
});
