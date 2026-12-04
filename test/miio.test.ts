import assert from 'node:assert/strict'
import { createCipheriv, createHash } from 'node:crypto'
import { createSocket, type Socket } from 'node:dgram'
import { after, before, describe, it } from 'node:test'
import {
  createDevice,
  decode,
  DeviceError,
  DeviceTimeoutError,
  encode,
  HELLO,
} from '../src/miio.ts'

const TOKEN_HEX = '00112233445566778899aabbccddeeff'
const token = Buffer.from(TOKEN_HEX, 'hex')
const DEVICE_ID = 0x12345678
const STAMP = 1000

type Behaviour = 'ok' | 'error' | 'silent' | 'bad-checksum' | 'ignore-first'

/** A fake vacuum on localhost speaking the miIO protocol. */
async function fakeDevice(behaviour: Behaviour) {
  const received: { method?: string; params?: unknown[]; stamp: number }[] = []
  const socket: Socket = createSocket('udp4')
  let requests = 0
  socket.on('message', (msg, from) => {
    const reply = (buf: Buffer) => {
      socket.send(buf, from.port, from.address)
    }
    if (msg.equals(HELLO)) {
      const hello = Buffer.alloc(32, 0xff)
      hello.writeUInt16BE(0x2131, 0)
      hello.writeUInt16BE(32, 2)
      hello.writeUInt32BE(0, 4)
      hello.writeUInt32BE(DEVICE_ID, 8)
      hello.writeUInt32BE(STAMP, 12)
      reply(hello)
      return
    }
    const packet = decode(token, msg)
    assert.ok(packet?.payload, 'device received an invalid packet')
    assert.equal(packet.deviceId, DEVICE_ID)
    received.push({
      method: packet.payload.method,
      params: packet.payload.params,
      stamp: packet.stamp,
    })
    requests++
    const id = packet.payload.id
    if (behaviour === 'silent') return
    if (behaviour === 'ignore-first' && requests === 1) return
    if (behaviour === 'error') {
      reply(
        encode(token, DEVICE_ID, STAMP, {
          id,
          error: { code: -5001, message: 'invalid_arg' },
        })
      )
      return
    }
    const good = encode(token, DEVICE_ID, STAMP, { id, result: ['ok'] })
    if (behaviour === 'bad-checksum') good[20] = (good[20] ?? 0) ^ 0xff
    reply(good)
  })
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve))
  return { port: socket.address().port, received, close: () => socket.close() }
}

describe('miio', () => {
  it('encode/decode round-trips a payload', () => {
    const packet = decode(
      token,
      encode(token, DEVICE_ID, 42, { id: 7, method: 'get_status', params: [] })
    )
    assert.deepEqual(packet, {
      deviceId: DEVICE_ID,
      stamp: 42,
      payload: { id: 7, method: 'get_status', params: [] },
    })
  })

  it('decode rejects a packet signed with another token', () => {
    const other = Buffer.alloc(16, 1)
    assert.equal(
      decode(token, encode(other, DEVICE_ID, 42, { id: 1 })),
      undefined
    )
  })

  it('decode strips NULs and control characters from replies', () => {
    // Real devices often send a trailing NUL; build such a packet by hand.
    const key = createHash('md5').update(token).digest()
    const iv = createHash('md5').update(key).update(token).digest()
    const cipher = createCipheriv('aes-128-cbc', key, iv)
    const body = Buffer.concat([
      cipher.update('{"id":1,\x01"result":0}\0'),
      cipher.final(),
    ])
    const header = Buffer.alloc(32)
    header.writeUInt16BE(0x2131, 0)
    header.writeUInt16BE(32 + body.length, 2)
    header.writeUInt32BE(DEVICE_ID, 8)
    createHash('md5')
      .update(header.subarray(0, 16))
      .update(token)
      .update(body)
      .digest()
      .copy(header, 16)
    assert.deepEqual(decode(token, Buffer.concat([header, body]))?.payload, {
      id: 1,
      result: 0,
    })
  })

  describe('createDevice', () => {
    const devices: { close(): void }[] = []
    const setup = async (behaviour: Behaviour, attempts = 2) => {
      const fake = await fakeDevice(behaviour)
      devices.push(fake)
      return {
        fake,
        device: createDevice('127.0.0.1', TOKEN_HEX, {
          port: fake.port,
          timeoutMs: 100,
          attempts,
        }),
      }
    }
    after(() => {
      for (const d of devices) d.close()
    })

    it('handshakes, sends the command and returns the result', async () => {
      const { fake, device } = await setup('ok')
      assert.deepEqual(await device.call('app_goto_target', [1, 2]), ['ok'])
      assert.equal(fake.received.length, 1)
      const [request] = fake.received
      assert.ok(request)
      assert.equal(request.method, 'app_goto_target')
      assert.deepEqual(request.params, [1, 2])
      assert.ok(request.stamp > STAMP)
    })

    it('throws DeviceError when the device returns an error', async () => {
      const { device } = await setup('error')
      await assert.rejects(device.call('app_charge'), DeviceError)
    })

    it('retries after a lost reply', async () => {
      const { fake, device } = await setup('ignore-first')
      assert.deepEqual(await device.call('app_stop'), ['ok'])
      assert.equal(fake.received.length, 2)
    })

    it('ignores replies with a bad checksum and times out', async () => {
      const { device } = await setup('bad-checksum')
      await assert.rejects(device.call('app_stop'), DeviceTimeoutError)
    })

    it('throws DeviceTimeoutError when the device never answers', async () => {
      const { device } = await setup('silent', 3)
      await assert.rejects(device.call('app_stop'), DeviceTimeoutError)
    })

    describe('with no device listening', () => {
      let port: number
      before(async () => {
        const s = createSocket('udp4')
        await new Promise<void>((resolve) => s.bind(0, '127.0.0.1', resolve))
        port = s.address().port
        s.close()
      })
      it('throws DeviceTimeoutError', async () => {
        const device = createDevice('127.0.0.1', TOKEN_HEX, {
          port,
          timeoutMs: 50,
          attempts: 2,
        })
        await assert.rejects(device.call('app_stop'), DeviceTimeoutError)
      })
    })
  })
})
