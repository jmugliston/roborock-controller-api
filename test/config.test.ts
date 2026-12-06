import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { loadConfig } from '../src/config.ts'

const base = {
  DEVICE_ADDRESS: '192.168.1.50',
  DEVICE_TOKEN: '00112233445566778899aabbccddeeff',
}

const errorFor = (env: Record<string, string>) => {
  try {
    loadConfig(env)
  } catch (err) {
    return (err as Error).message
  }
  assert.fail('expected loadConfig to throw')
}

describe('loadConfig', () => {
  it('applies defaults', () => {
    assert.deepEqual(loadConfig(base), {
      deviceAddress: '192.168.1.50',
      deviceToken: '00112233445566778899aabbccddeeff',
      binTarget: { x: 0, y: 0 },
      binSchedule: undefined,
      apiToken: undefined,
      port: 3000,
      logLevel: 'info',
    })
  })

  it('reads every setting', () => {
    const config = loadConfig({
      ...base,
      BIN_TARGET: '25500, -100',
      BIN_SCHEDULE_ENABLED: 'true',
      BIN_SCHEDULE_CRON: '30 6 * * 1-5',
      API_TOKEN: 'a'.repeat(32),
      PORT: '8080',
      LOG_LEVEL: 'debug',
    })
    assert.deepEqual(config.binTarget, { x: 25500, y: -100 })
    assert.equal(config.binSchedule, '30 6 * * 1-5')
    assert.equal(config.apiToken, 'a'.repeat(32))
    assert.equal(config.port, 8080)
    assert.equal(config.logLevel, 'debug')
  })

  it('uses the default cron when the schedule is enabled', () => {
    assert.equal(
      loadConfig({ ...base, BIN_SCHEDULE_ENABLED: 'true' }).binSchedule,
      '0 7 * * *',
    )
  })

  it('treats an empty API_TOKEN as unset', () => {
    assert.equal(loadConfig({ ...base, API_TOKEN: '' }).apiToken, undefined)
  })

  it('returns a frozen object', () => {
    assert.ok(Object.isFrozen(loadConfig(base)))
  })

  it('lists every problem at once', () => {
    const message = errorFor({})
    assert.match(message, /DEVICE_ADDRESS is required/)
    assert.match(message, /DEVICE_TOKEN must be 32 hex/)
  })

  const invalid: [string, Record<string, string>, RegExp][] = [
    ['short token', { DEVICE_TOKEN: 'abc' }, /DEVICE_TOKEN/],
    ['non-hex token', { DEVICE_TOKEN: 'z'.repeat(32) }, /DEVICE_TOKEN/],
    ['one coordinate', { BIN_TARGET: '100' }, /BIN_TARGET/],
    ['three coordinates', { BIN_TARGET: '1,2,3' }, /BIN_TARGET/],
    ['non-numeric target', { BIN_TARGET: 'a,b' }, /BIN_TARGET/],
    ['fractional target', { BIN_TARGET: '1.5,2' }, /BIN_TARGET/],
    ['bad boolean', { BIN_SCHEDULE_ENABLED: 'yes' }, /BIN_SCHEDULE_ENABLED/],
    [
      'bad cron',
      { BIN_SCHEDULE_ENABLED: 'true', BIN_SCHEDULE_CRON: 'not a cron' },
      /BIN_SCHEDULE_CRON/,
    ],
    [
      'short API token',
      { API_TOKEN: 'password' },
      /API_TOKEN must be at least 32/,
    ],
    ['bad port', { PORT: '70000' }, /PORT/],
    ['bad log level', { LOG_LEVEL: 'loud' }, /LOG_LEVEL/],
  ]
  for (const [name, env, pattern] of invalid) {
    it(`rejects ${name}`, () => {
      assert.match(errorFor({ ...base, ...env }), pattern)
    })
  }

  it('ignores an invalid cron when the schedule is disabled', () => {
    assert.equal(
      loadConfig({ ...base, BIN_SCHEDULE_CRON: 'nope' }).binSchedule,
      undefined,
    )
  })
})
