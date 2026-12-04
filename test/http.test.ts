import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Commands, Status } from '../src/commands.ts'
import { buildApp } from '../src/http.ts'
import { DeviceError, DeviceTimeoutError } from '../src/miio.ts'

const API_TOKEN = 'a-very-long-api-token-for-testing-0123456789'
const STATUS: Status = {
  state: 'charging',
  stateCode: 8,
  battery: 100,
  errorCode: 0,
}

function fakeCommands(fail?: Error) {
  const calls: string[] = []
  const run = async <T>(name: string, value: T) => {
    calls.push(name)
    await Promise.resolve()
    if (fail) throw fail
    return value
  }
  const commands: Commands = {
    goToBin: () => run('goToBin', undefined),
    dock: () => run('dock', undefined),
    status: () => run('status', STATUS),
  }
  return { commands, calls }
}

describe('http', () => {
  it('GET / returns the banner', async () => {
    const res = await buildApp(fakeCommands().commands).inject({
      method: 'GET',
      url: '/',
    })
    assert.equal(res.statusCode, 200)
    assert.equal(res.body, 'Roborock controller API')
  })

  it('GET /healthcheck returns ok without touching the device', async () => {
    const { commands, calls } = fakeCommands()
    const res = await buildApp(commands, { apiToken: API_TOKEN }).inject({
      method: 'GET',
      url: '/healthcheck',
    })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), { ok: true })
    assert.deepEqual(calls, [])
  })

  it('POST /go/bin sends the robot to the bin', async () => {
    const { commands, calls } = fakeCommands()
    const res = await buildApp(commands).inject({
      method: 'POST',
      url: '/go/bin',
    })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), { done: true })
    assert.deepEqual(calls, ['goToBin'])
  })

  it('POST /go/dock docks the robot', async () => {
    const { commands, calls } = fakeCommands()
    const res = await buildApp(commands).inject({
      method: 'POST',
      url: '/go/dock',
    })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), { done: true })
    assert.deepEqual(calls, ['dock'])
  })

  it('GET /status returns the robot status', async () => {
    const res = await buildApp(fakeCommands().commands).inject({
      method: 'GET',
      url: '/status',
    })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), STATUS)
  })

  it('GET on action routes is not allowed', async () => {
    const { commands, calls } = fakeCommands()
    const app = buildApp(commands)
    for (const url of ['/go/bin', '/go/dock']) {
      assert.equal((await app.inject({ method: 'GET', url })).statusCode, 404)
    }
    assert.deepEqual(calls, [])
  })

  it('maps a device timeout to 504 without leaking details', async () => {
    const app = buildApp(
      fakeCommands(new DeviceTimeoutError('Device at 10.0.0.1 did not respond'))
        .commands
    )
    const res = await app.inject({ method: 'POST', url: '/go/dock' })
    assert.equal(res.statusCode, 504)
    assert.deepEqual(res.json(), {
      statusCode: 504,
      error: 'Gateway Timeout',
      message: 'Device did not respond',
    })
  })

  it('maps a device error to 502 without leaking details', async () => {
    const app = buildApp(
      fakeCommands(new DeviceError('Device rejected app_charge: secret'))
        .commands
    )
    const res = await app.inject({ method: 'POST', url: '/go/bin' })
    assert.equal(res.statusCode, 502)
    assert.deepEqual(res.json(), {
      statusCode: 502,
      error: 'Bad Gateway',
      message: 'Device rejected command',
    })
  })

  it('maps unexpected errors to a generic 500', async () => {
    const app = buildApp(fakeCommands(new Error('boom')).commands)
    const res = await app.inject({ method: 'GET', url: '/status' })
    assert.equal(res.statusCode, 500)
    assert.deepEqual(res.json(), {
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Internal Server Error',
    })
  })

  describe('with API_TOKEN set', () => {
    const routes = [
      { method: 'POST', url: '/go/bin' },
      { method: 'POST', url: '/go/dock' },
      { method: 'GET', url: '/status' },
    ] as const

    const rejected: [string, string | undefined][] = [
      ['missing header', undefined],
      ['wrong token', 'Bearer wrong-token'],
      ['wrong scheme', `Basic ${API_TOKEN}`],
      ['no token', 'Bearer'],
      ['token prefix only', `Bearer ${API_TOKEN.slice(0, 10)}`],
    ]
    for (const [name, authorization] of rejected) {
      it(`rejects ${name} with 401`, async () => {
        const { commands, calls } = fakeCommands()
        const app = buildApp(commands, { apiToken: API_TOKEN })
        for (const route of routes) {
          const res = await app.inject({
            ...route,
            headers: authorization ? { authorization } : {},
          })
          assert.equal(res.statusCode, 401)
          assert.equal(res.headers['www-authenticate'], 'Bearer')
          assert.deepEqual(res.json(), {
            statusCode: 401,
            error: 'Unauthorized',
            message: 'Invalid or missing API token',
          })
        }
        assert.deepEqual(calls, [])
      })
    }

    it('accepts the correct token (scheme is case-insensitive)', async () => {
      const { commands, calls } = fakeCommands()
      const app = buildApp(commands, { apiToken: API_TOKEN })
      for (const route of routes) {
        const res = await app.inject({
          ...route,
          headers: { authorization: `bearer ${API_TOKEN}` },
        })
        assert.equal(res.statusCode, 200)
      }
      assert.deepEqual(calls, ['goToBin', 'dock', 'status'])
    })

    it('leaves / open', async () => {
      const res = await buildApp(fakeCommands().commands, {
        apiToken: API_TOKEN,
      }).inject({ method: 'GET', url: '/' })
      assert.equal(res.statusCode, 200)
    })
  })
})
