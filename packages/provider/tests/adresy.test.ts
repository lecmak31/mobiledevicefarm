import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  isLoopbackOnly,
  buildStreamUrl,
  detectNetworkAddress,
  networkCandidates,
  externalAddress,
  forgetAddress,
} from '../src/addresses.js';

/** Shorthand for the entry `os.networkInterfaces()` returns. */
function iface(address: string, over: Record<string, unknown> = {}) {
  return [
    {
      address: address,
      netmask: '255.255.255.0',
      family: 'IPv4' as const,
      mac: '00:00:00:00:00:00',
      internal: false,
      cidr: `${address}/24`,
      ...over,
    },
  ];
}

/**
 * The screen-stream address.
 *
 * The bug that forced this: the address built from `ADB_HOST`, i.e. `127.0.0.1`.
 * On a dev machine it works, because the browser sits next to the provider. On a
 * server every viewer looked for the stream on their own computer - the device
 * list and controls worked, so the symptom looked like a broken stream but was
 * plain configuration.
 */
describe('Externally visible addresses', () => {
  it('builds the stream address from host and port', () => {
    expect(buildStreamUrl('10.0.0.5', 28004)).toBe('ws://10.0.0.5:28004');
  });

  it('recognizes addresses that make the viewer look on their own machine', () => {
    expect(isLoopbackOnly('127.0.0.1')).toBe(true);
    expect(isLoopbackOnly('localhost')).toBe(true);
    expect(isLoopbackOnly('::1')).toBe(true);
    expect(isLoopbackOnly('')).toBe(true);
  });

  it('treats 0.0.0.0 as useless in a browser address', () => {
    // As a listen address it means "all interfaces", but put into a URL handed
    // to the browser it leads nowhere.
    expect(isLoopbackOnly('0.0.0.0')).toBe(true);
  });

  it('a network address passes without a warning', () => {
    expect(isLoopbackOnly('10.0.0.5')).toBe(false);
    expect(isLoopbackOnly('farma.local')).toBe(false);
  });

  it('is not fooled by letter case or spaces', () => {
    expect(isLoopbackOnly(' LocalHost ')).toBe(true);
  });
});

/**
 * Detecting the machine's address.
 *
 * Typing an IP into a file was the last thing separating a fresh install from a
 * working preview - and the machine knows its own address. The guess must,
 * however, avoid addresses that look valid but don't lead to the farm.
 */
describe('Detecting the network-visible address', () => {
  it('takes the network adapter address', () => {
    expect(
      detectNetworkAddress({ lo0: iface('127.0.0.1', { internal: true }), en0: iface('192.168.1.7') })
    ).toBe('192.168.1.7');
  });

  it('skips Docker bridges', () => {
    // A bridge address is reachable only from this machine - it would look good
    // and work for no one.
    expect(
      detectNetworkAddress({ docker0: iface('172.17.0.1'), eth0: iface('10.0.0.5') })
    ).toBe('10.0.0.5');
  });

  it('skips tunnels and system service interfaces', () => {
    expect(
      detectNetworkAddress({ utun3: iface('100.64.0.2'), en0: iface('192.168.1.7') })
    ).toBe('192.168.1.7');
  });

  it('skips an address marked internal, even on a regular adapter', () => {
    // VM adapters can be named like a real NIC, yet the system still reports them
    // as "internal" - the only signal that nobody from outside gets in that way.
    expect(
      detectNetworkAddress({
        en1: iface('10.211.55.2', { internal: true }),
        en0: iface('192.168.1.7'),
      })
    ).toBe('192.168.1.7');
  });

  it('skips an address from failed DHCP', () => {
    // 169.254.x means "I didn't get an address", not "I have an address".
    expect(detectNetworkAddress({ en0: iface('169.254.3.9') })).toBeNull();
  });

  it('prefers wired over wireless when both exist', () => {
    expect(
      detectNetworkAddress({ wlan0: iface('192.168.1.30'), eth0: iface('10.0.0.5') })
    ).toBe('10.0.0.5');
  });

  it('a machine without a network gets no made-up address', () => {
    // Better to stay on loopback and warn than to announce an address where
    // nobody is listening.
    expect(detectNetworkAddress({ lo0: iface('127.0.0.1', { internal: true }) })).toBeNull();
  });

  it('understands the older numeric address family', () => {
    expect(detectNetworkAddress({ en0: iface('192.168.1.7', { family: 4 }) })).toBe('192.168.1.7');
  });

  it('lists all candidates, not just the chosen one', () => {
    const candidates = networkCandidates({
      en0: iface('192.168.1.7'),
      eth1: iface('10.0.0.5'),
      docker0: iface('172.17.0.1'),
    });

    expect(candidates.map((k) => k.address)).toEqual(['192.168.1.7', '10.0.0.5']);
  });
});

/**
 * The address computed on the fly, not once at startup.
 *
 * Detecting at launch lasted until the first network change: a laptop moved
 * between Wi-Fi networks kept announcing the old address, so the preview sat at
 * "connecting" with healthy phones, provider and server. The symptom looked like
 * a stream failure but was a stale address.
 */
describe('Address announced on the fly', () => {
  const savedHost = process.env.EXTERNAL_HOST;

  beforeEach(() => {
    delete process.env.EXTERNAL_HOST;
    forgetAddress();
  });

  afterEach(() => {
    if (savedHost === undefined) delete process.env.EXTERNAL_HOST;
    else process.env.EXTERNAL_HOST = savedHost;
    forgetAddress();
  });

  it('the configured value wins over detection', () => {
    process.env.EXTERNAL_HOST = 'farma.local';
    expect(externalAddress()).toBe('farma.local');
  });

  it('an empty entry means "detect", not an empty address', () => {
    // A string of just spaces would produce `ws://   :28004`.
    process.env.EXTERNAL_HOST = '   ';
    expect(externalAddress(0, () => '10.0.0.5')).toBe('10.0.0.5');
  });

  it('caches the address briefly instead of asking the kernel on every heartbeat', () => {
    let reported = '10.0.0.5';
    const detect = () => reported;

    expect(externalAddress(1_000, detect)).toBe('10.0.0.5');
    reported = '10.0.0.9';
    expect(externalAddress(1_100, detect)).toBe('10.0.0.5');
  });

  it('after a network change announces the new address, not the old one', () => {
    // The whole difference between a laptop that gets back to work after a Wi-Fi
    // change and one that announces the old address until a restart.
    let reported = '192.168.100.223';
    const detect = () => reported;
    externalAddress(1_000, detect);

    reported = '192.168.1.123';

    expect(externalAddress(1_000 + 15_001, detect)).toBe('192.168.1.123');
  });

  it('a machine without a network announces loopback, not an empty address', () => {
    expect(externalAddress(0, () => null)).toBe('127.0.0.1');
  });
});

/**
 * The stream address behind a reverse proxy.
 *
 * A page served over https refuses to open `ws://` as mixed content - measured
 * on this farm along the way to WebCodecs. Behind a TLS proxy the address must
 * therefore go over `wss://`, with the port number left as a path, since the
 * proxy uses it to identify the phone.
 */
describe('Stream address', () => {
  it('without a proxy points straight at the provider', () => {
    expect(buildStreamUrl('192.168.1.123', 28004)).toBe('ws://192.168.1.123:28004');
  });

  it('with a public base appends the port as a path', () => {
    expect(buildStreamUrl('192.168.1.123', 28004, 'wss://farma.firma.pl/stream')).toBe(
      'wss://farma.firma.pl/stream/28004'
    );
  });

  it('avoids a double slash when the base ends with a slash', () => {
    // A human writes the config-file entry, so a trailing slash is only a matter
    // of time - and `//28004` is already a different path.
    expect(buildStreamUrl('10.0.0.5', 28005, 'wss://farma.firma.pl/stream/')).toBe(
      'wss://farma.firma.pl/stream/28005'
    );
  });

  it('an empty entry means no proxy, not an empty base', () => {
    // A variable left in `.env` as a hint must not turn the address into
    // `/28004` with no host.
    expect(buildStreamUrl('10.0.0.5', 28006, '   ')).toBe('ws://10.0.0.5:28006');
    expect(buildStreamUrl('10.0.0.5', 28006, '')).toBe('ws://10.0.0.5:28006');
  });
});
