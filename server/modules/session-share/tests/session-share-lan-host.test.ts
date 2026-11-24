import assert from 'node:assert/strict';
import test from 'node:test';
import type os from 'node:os';

import { readLanHost } from '@/modules/session-share/session-share.routes.js';

type Interfaces = ReturnType<typeof os.networkInterfaces>;

const iface = (address: string, internal = false) => ({
  address,
  internal,
  family: 'IPv4',
  netmask: '255.255.255.0',
  mac: '00:00:00:00:00:00',
  cidr: `${address}/24`,
}) as NonNullable<Interfaces[string]>[number];

test('readLanHost 는 루프백·링크로컬을 건너뛰고 첫 LAN IPv4 를 돌려준다', () => {
  const interfaces: Interfaces = {
    lo0: [iface('127.0.0.1', true)],
    en5: [iface('169.254.10.2')],
    en0: [iface('192.168.25.77')],
  };
  assert.equal(readLanHost(undefined, interfaces), '192.168.25.77');
  assert.equal(readLanHost('0.0.0.0', interfaces), '192.168.25.77');
});

test('readLanHost 는 서버가 루프백에만 묶여 있으면 null 이다', () => {
  assert.equal(readLanHost('127.0.0.1', { en0: [iface('192.168.25.77')] }), null);
});
