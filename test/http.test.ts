import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Commands, Consumables, Status, Summary } from '../src/commands.ts'
import { buildApp } from '../src/http.ts'
import { DeviceError, DeviceTimeoutError } from '../src/miio.ts'

const API_TOKEN = 'a-very-long-api-token-for-testing-0123456789'
const STATUS: Status = {
  state: 'charging',
  stateCode: 8,
  battery: 100,
  errorCode: 0,
  fanSpeed: 'balanced',
  waterLevel: 'medium',
  cleanTimeSeconds: 0,
  cleanAreaM2: 0,
}
const CONSUMABLES: Consumables = {
  mainBrush: { usedHours: 10, remainingPercent: 97 },
  sideBrush: { usedHours: 10, remainingPercent: 95 },
  filter: { usedHours: 10, remainingPercent: 93 },
  sensors: { usedHours: 10, remainingPercent: 67 },
}
const SUMMARY: Summary = {
  totalCleanTimeSeconds: 3600,
  totalCleanAreaM2: 50,
  cleanCount: 2,
}

function fakeCommands(fail?: Error) {
  const calls: unknown[] = []
  const run = async <T>(name: string, value: T, arg?: string) => {
    calls.push(arg === undefined ? name : [name, arg])
    await Promise.resolve()
    if (fail) throw fail
    return value
  }
  const commands: Commands = {
    goToBin: () => run('goToBin', undefined),
    dock: () => run('dock', undefined),
    startCleaning: () => run('startCleaning', undefined),
    pause: () => run('pause', undefined),
    spotClean: () => run('spotClean', undefined),
    locate: () => run('locate', undefined),
    setFanSpeed: (speed) => run('setFanSpeed', undefined, speed),
    setWaterLevel: (level) => run('setWaterLevel', undefined, level),
    status: () => run('status', STATUS),
    consumables: () => run('consumables', CONSUMABLES),
    resetConsumable: (name) => run('resetConsumable', undefined, name),
    summary: () => run('summary', SUMMARY),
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

  for (const [url, name] of [
    ['/clean/start', 'startCleaning'],
    ['/clean/pause', 'pause'],
    ['/clean/spot', 'spotClean'],
    ['/locate', 'locate'],
  ] as const) {
    it(`POST ${url} calls ${name}`, async () => {
      const { commands, calls } = fakeCommands()
      const res = await buildApp(commands).inject({ method: 'POST', url })
      assert.equal(res.statusCode, 200)
      assert.deepEqual(res.json(), { done: true })
      assert.deepEqual(calls, [name])
    })
  }

  it('PUT /fan-speed sets the fan speed', async () => {
    const { commands, calls } = fakeCommands()
    const res = await buildApp(commands).inject({
      method: 'PUT',
      url: '/fan-speed',
      payload: { speed: 'turbo' },
    })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), { done: true })
    assert.deepEqual(calls, [['setFanSpeed', 'turbo']])
  })

  it('PUT /water-level sets the water level', async () => {
    const { commands, calls } = fakeCommands()
    const res = await buildApp(commands).inject({
      method: 'PUT',
      url: '/water-level',
      payload: { level: 'high' },
    })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(calls, [['setWaterLevel', 'high']])
  })

  it('rejects invalid settings with 400 without touching the device', async () => {
    const { commands, calls } = fakeCommands()
    const app = buildApp(commands)
    for (const [url, payload] of [
      ['/fan-speed', { speed: 'ludicrous' }],
      ['/fan-speed', {}],
      ['/water-level', { level: 102 }],
    ] as const) {
      const res = await app.inject({ method: 'PUT', url, payload })
      assert.equal(res.statusCode, 400, `${url} ${JSON.stringify(payload)}`)
    }
    assert.deepEqual(calls, [])
  })

  it('GET /consumables returns consumable wear', async () => {
    const res = await buildApp(fakeCommands().commands).inject({
      method: 'GET',
      url: '/consumables',
    })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), CONSUMABLES)
  })

  it('POST /consumables/:name/reset resets a known consumable', async () => {
    const { commands, calls } = fakeCommands()
    const app = buildApp(commands)
    const ok = await app.inject({
      method: 'POST',
      url: '/consumables/filter/reset',
    })
    assert.equal(ok.statusCode, 200)
    const bad = await app.inject({
      method: 'POST',
      url: '/consumables/engine/reset',
    })
    assert.equal(bad.statusCode, 400)
    assert.deepEqual(calls, [['resetConsumable', 'filter']])
  })

  it('GET /summary returns lifetime totals', async () => {
    const res = await buildApp(fakeCommands().commands).inject({
      method: 'GET',
      url: '/summary',
    })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), SUMMARY)
  })

  it('GET on action routes is not allowed', async () => {
    const { commands, calls } = fakeCommands()
    const app = buildApp(commands)
    for (const url of ['/go/bin', '/go/dock', '/clean/start', '/locate']) {
      assert.equal((await app.inject({ method: 'GET', url })).statusCode, 404)
    }
    assert.deepEqual(calls, [])
  })

  it('maps a device timeout to 504 without leaking details', async () => {
    const app = buildApp(
      fakeCommands(new DeviceTimeoutError('Device at 10.0.0.1 did not respond'))
        .commands,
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
        .commands,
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
      { method: 'POST', url: '/clean/start' },
      { method: 'PUT', url: '/fan-speed', payload: { speed: 'max' } },
      { method: 'GET', url: '/consumables' },
      { method: 'POST', url: '/consumables/filter/reset' },
      { method: 'GET', url: '/summary' },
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
      assert.deepEqual(calls, [
        'goToBin',
        'dock',
        'status',
        'startCleaning',
        ['setFanSpeed', 'max'],
        'consumables',
        ['resetConsumable', 'filter'],
        'summary',
      ])
    })

    it('leaves / open', async () => {
      const res = await buildApp(fakeCommands().commands, {
        apiToken: API_TOKEN,
      }).inject({ method: 'GET', url: '/' })
      assert.equal(res.statusCode, 200)
    })
  })
})
