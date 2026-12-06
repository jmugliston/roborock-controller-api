/**
 * Minimal client for the Xiaomi miIO local UDP protocol (port 54321).
 *
 * Packet layout (big-endian): 0x2131 magic · uint16 length · uint32 unknown ·
 * uint32 device id · uint32 stamp · 16 byte checksum · AES-128-CBC payload.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomInt,
} from 'node:crypto'
import { createSocket, type Socket } from 'node:dgram'

export class DeviceTimeoutError extends Error {
  name = 'DeviceTimeoutError'
}
export class DeviceError extends Error {
  name = 'DeviceError'
}

export interface Device {
  call(method: string, params?: unknown[]): Promise<unknown>
}

interface DeviceOptions {
  port?: number
  timeoutMs?: number
  attempts?: number
}

interface Message {
  id?: number
  method?: string
  params?: unknown[]
  result?: unknown
  error?: { code?: number; message?: string }
}

interface Packet {
  deviceId: number
  stamp: number
  payload?: Message
}

const MAGIC = 0x2131
// Devices sometimes pad replies with NULs and stray control characters.
// eslint-disable-next-line no-control-regex
const JUNK = /[\x00-\x09\x0B\x0C\x0E-\x1F\x7F-\x9F]/g

const md5 = (...parts: Buffer[]) => {
  const hash = createHash('md5')
  for (const part of parts) hash.update(part)
  return hash.digest()
}

const cipherKeys = (token: Buffer) => {
  const key = md5(token)
  return { key, iv: md5(key, token) }
}

/** The handshake ("hello") packet: 32 byte header with everything after the length set to 0xFF. */
export const HELLO = Buffer.alloc(32, 0xff)
HELLO.writeUInt16BE(MAGIC, 0)
HELLO.writeUInt16BE(32, 2)

export function encode(
  token: Buffer,
  deviceId: number,
  stamp: number,
  payload: Message,
): Buffer {
  return encodeRaw(token, deviceId, stamp, JSON.stringify(payload))
}

/** Like `encode`, but with the plaintext given verbatim (lets tests craft malformed payloads). */
export function encodeRaw(
  token: Buffer,
  deviceId: number,
  stamp: number,
  plaintext: string,
): Buffer {
  const { key, iv } = cipherKeys(token)
  const cipher = createCipheriv('aes-128-cbc', key, iv)
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const header = Buffer.alloc(32)
  header.writeUInt16BE(MAGIC, 0)
  header.writeUInt16BE(32 + body.length, 2)
  header.writeUInt32BE(deviceId, 8)
  header.writeUInt32BE(stamp, 12)
  md5(header.subarray(0, 16), token, body).copy(header, 16)
  return Buffer.concat([header, body])
}

/** Returns undefined for anything that isn't a valid packet for this token. */
export function decode(token: Buffer, msg: Buffer): Packet | undefined {
  if (msg.length < 32 || msg.readUInt16BE(0) !== MAGIC) return undefined
  const packet: Packet = {
    deviceId: msg.readUInt32BE(8),
    stamp: msg.readUInt32BE(12),
  }
  const body = msg.subarray(32)
  if (body.length === 0) return packet
  if (!md5(msg.subarray(0, 16), token, body).equals(msg.subarray(16, 32)))
    return undefined
  try {
    const { key, iv } = cipherKeys(token)
    const decipher = createDecipheriv('aes-128-cbc', key, iv)
    const text = Buffer.concat([
      decipher.update(body),
      decipher.final(),
    ]).toString('utf8')
    packet.payload = JSON.parse(text.replace(JUNK, '')) as Message
    return packet
  } catch {
    return undefined
  }
}

export function createDevice(
  address: string,
  tokenHex: string,
  { port = 54321, timeoutMs = 2000, attempts = 5 }: DeviceOptions = {},
): Device {
  const token = Buffer.from(tokenHex, 'hex')

  /** Sends `packet(attempt)` until `accept` returns a value, retrying on timeout. */
  async function exchange<T>(
    socket: Socket,
    packet: (attempt: number) => Buffer,
    accept: (msg: Buffer) => T | undefined,
  ): Promise<T> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const result = await new Promise<T | undefined>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer)
          socket.off('message', onMessage)
        }
        const onMessage = (msg: Buffer) => {
          const value = accept(msg)
          if (value === undefined) return
          cleanup()
          resolve(value)
        }
        const timer = setTimeout(() => {
          cleanup()
          resolve(undefined)
        }, timeoutMs)
        socket.on('message', onMessage)
        socket.send(packet(attempt), port, address, (err) => {
          if (!err) return
          cleanup()
          reject(
            new DeviceTimeoutError(`Device unreachable: ${err.message}`, {
              cause: err,
            }),
          )
        })
      })
      if (result !== undefined) return result
    }
    throw new DeviceTimeoutError(`Device at ${address} did not respond`)
  }

  return {
    async call(method, params = []) {
      const socket = createSocket('udp4')
      try {
        const hello = await exchange(
          socket,
          () => HELLO,
          (msg) => decode(token, msg),
        )
        const helloAt = Date.now()
        const firstId = randomInt(1, 9000)
        const ids = new Set<number>()

        const reply = await exchange(
          socket,
          (attempt) => {
            const id = firstId + attempt * 100
            ids.add(id)
            const stamp =
              hello.stamp + 1 + Math.floor((Date.now() - helloAt) / 1000)
            return encode(token, hello.deviceId, stamp, { id, method, params })
          },
          (msg) => {
            const payload = decode(token, msg)?.payload
            return payload?.id !== undefined && ids.has(payload.id)
              ? payload
              : undefined
          },
        )

        if (reply.error) {
          throw new DeviceError(
            `Device rejected ${method}: ${reply.error.message ?? 'unknown error'} (${String(reply.error.code)})`,
          )
        }
        return reply.result
      } finally {
        socket.close()
      }
    },
  }
}
