import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { assertOk, createCommands } from '../src/commands.ts'
import { DeviceError, type Device } from '../src/miio.ts'

/** Records calls and answers from a per-method table. */
function fakeDevice(results: Record<string, unknown> = {}, delayMs = 0) {
  const calls: { method: string; params?: unknown[] }[] = []
  const device: Device = {
    async call(method, params) {
      calls.push({ method, params })
      await new Promise((resolve) => setTimeout(resolve, delayMs))
      return method in results ? results[method] : ['ok']
    },
  }
  return { device, calls }
}

describe('assertOk', () => {
  it('accepts 0 and ["ok"]', () => {
    assertOk('m', 0)
    assertOk('m', ['ok'])
  })
  it('rejects anything else', () => {
    for (const bad of [1, ['nope'], 'ok', null, undefined, ['ok', 'ok']]) {
      assert.throws(() => {
        assertOk('m', bad)
      }, DeviceError)
    }
  })
})

describe('commands', () => {
  it('goToBin sends app_goto_target with the bin coordinates', async () => {
    const { device, calls } = fakeDevice()
    await createCommands(device, { x: 1, y: 2 }).goToBin()
    assert.deepEqual(calls, [{ method: 'app_goto_target', params: [1, 2] }])
  })

  it('dock sends app_stop then app_charge', async () => {
    const { device, calls } = fakeDevice()
    await createCommands(device, { x: 0, y: 0 }).dock()
    assert.deepEqual(
      calls.map((c) => c.method),
      ['app_stop', 'app_charge']
    )
  })

  it('dock stops if app_stop fails', async () => {
    const { device, calls } = fakeDevice({ app_stop: ['failed'] })
    await assert.rejects(
      createCommands(device, { x: 0, y: 0 }).dock(),
      DeviceError
    )
    assert.deepEqual(
      calls.map((c) => c.method),
      ['app_stop']
    )
  })

  it('status maps get_status', async () => {
    const { device } = fakeDevice({
      get_status: [{ state: 8, battery: 97, error_code: 0, other: 1 }],
    })
    assert.deepEqual(await createCommands(device, { x: 0, y: 0 }).status(), {
      state: 'charging',
      stateCode: 8,
      battery: 97,
      errorCode: 0,
    })
  })

  it('status reports unknown state codes', async () => {
    const { device } = fakeDevice({
      get_status: [{ state: 999, battery: 50, error_code: 3 }],
    })
    const status = await createCommands(device, { x: 0, y: 0 }).status()
    assert.equal(status.state, 'unknown')
    assert.equal(status.errorCode, 3)
  })

  it('status rejects malformed replies', async () => {
    const { device } = fakeDevice({ get_status: ['ok'] })
    await assert.rejects(
      createCommands(device, { x: 0, y: 0 }).status(),
      DeviceError
    )
  })

  it('runs commands one at a time, even after a failure', async () => {
    let active = 0
    let maxActive = 0
    const device: Device = {
      async call(method) {
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 10))
        active--
        return method === 'app_goto_target' ? ['fail'] : ['ok']
      },
    }
    const commands = createCommands(device, { x: 0, y: 0 })
    const results = await Promise.allSettled([
      commands.goToBin(),
      commands.dock(),
      commands.goToBin(),
    ])
    assert.equal(maxActive, 1)
    assert.deepEqual(
      results.map((r) => r.status),
      ['rejected', 'fulfilled', 'rejected']
    )
  })
})
