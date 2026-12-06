import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { assertOk, createCommands } from '../src/commands.ts'
import { DeviceError, type Device } from '../src/miio.ts'

/** Records calls and answers from a per-method table. */
function fakeDevice(results: Record<string, unknown> = {}, delayMs = 0) {
  const calls: { method: string; params?: unknown[] }[] = []
  const device: Device = {
    async call(method, params) {
      calls.push({ method, params })
      await sleep(delayMs)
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
      ['app_stop', 'app_charge'],
    )
  })

  it('dock stops if app_stop fails', async () => {
    const { device, calls } = fakeDevice({ app_stop: ['failed'] })
    await assert.rejects(
      createCommands(device, { x: 0, y: 0 }).dock(),
      DeviceError,
    )
    assert.deepEqual(
      calls.map((c) => c.method),
      ['app_stop'],
    )
  })

  it('status maps get_status', async () => {
    const { device } = fakeDevice({
      get_status: [
        {
          state: 8,
          battery: 97,
          error_code: 0,
          fan_power: 103,
          water_box_mode: 201,
          clean_time: 1234,
          clean_area: 21_550_000,
          other: 1,
        },
      ],
    })
    assert.deepEqual(await createCommands(device, { x: 0, y: 0 }).status(), {
      state: 'charging',
      stateCode: 8,
      battery: 97,
      errorCode: 0,
      fanSpeed: 'turbo',
      waterLevel: 'low',
      cleanTimeSeconds: 1234,
      cleanAreaM2: 21.6,
    })
  })

  it('status reports unknown state codes', async () => {
    const { device } = fakeDevice({
      get_status: [{ state: 999, battery: 50, error_code: 3 }],
    })
    const status = await createCommands(device, { x: 0, y: 0 }).status()
    assert.equal(status.state, 'unknown')
    assert.equal(status.errorCode, 3)
    assert.equal(status.fanSpeed, 'unknown')
    assert.equal(status.waterLevel, 'unknown')
  })

  it('status rejects malformed replies', async () => {
    const { device } = fakeDevice({ get_status: ['ok'] })
    await assert.rejects(
      createCommands(device, { x: 0, y: 0 }).status(),
      DeviceError,
    )
  })

  for (const [name, method] of [
    ['startCleaning', 'app_start'],
    ['pause', 'app_pause'],
    ['spotClean', 'app_spot'],
    ['locate', 'find_me'],
  ] as const) {
    it(`${name} sends ${method}`, async () => {
      const { device, calls } = fakeDevice()
      await createCommands(device, { x: 0, y: 0 })[name]()
      assert.deepEqual(calls, [{ method, params: undefined }])
    })
  }

  it('setFanSpeed and setWaterLevel send the mode codes', async () => {
    const { device, calls } = fakeDevice()
    const commands = createCommands(device, { x: 0, y: 0 })
    await commands.setFanSpeed('quiet')
    await commands.setFanSpeed('max')
    await commands.setWaterLevel('off')
    assert.deepEqual(calls, [
      { method: 'set_custom_mode', params: [101] },
      { method: 'set_custom_mode', params: [104] },
      { method: 'set_water_box_custom_mode', params: [200] },
    ])
  })

  it('consumables reports hours used and percent remaining', async () => {
    const { device } = fakeDevice({
      get_consumable: [
        {
          main_brush_work_time: 150 * 3600,
          side_brush_work_time: 50 * 3600,
          filter_work_time: 200 * 3600,
          sensor_dirty_time: 1800,
        },
      ],
    })
    assert.deepEqual(
      await createCommands(device, { x: 0, y: 0 }).consumables(),
      {
        mainBrush: { usedHours: 150, remainingPercent: 50 },
        sideBrush: { usedHours: 50, remainingPercent: 75 },
        filter: { usedHours: 200, remainingPercent: 0 },
        sensors: { usedHours: 0.5, remainingPercent: 98 },
      },
    )
  })

  it('resetConsumable sends the device counter name', async () => {
    const { device, calls } = fakeDevice()
    await createCommands(device, { x: 0, y: 0 }).resetConsumable('sideBrush')
    assert.deepEqual(calls, [
      { method: 'reset_consumable', params: ['side_brush_work_time'] },
    ])
  })

  it('summary parses both the array and object reply formats', async () => {
    const expected = {
      totalCleanTimeSeconds: 7200,
      totalCleanAreaM2: 30,
      cleanCount: 4,
    }
    for (const reply of [
      [7200, 30_400_000, 4, [1, 2, 3]],
      { clean_time: 7200, clean_area: 30_400_000, clean_count: 4 },
    ]) {
      const { device } = fakeDevice({ get_clean_summary: reply })
      assert.deepEqual(
        await createCommands(device, { x: 0, y: 0 }).summary(),
        expected,
      )
    }
  })

  it('read commands reject malformed replies', async () => {
    const { device } = fakeDevice({
      get_consumable: 'nope',
      get_clean_summary: null,
    })
    const commands = createCommands(device, { x: 0, y: 0 })
    await assert.rejects(commands.consumables(), DeviceError)
    await assert.rejects(commands.summary(), DeviceError)
  })

  it('runs commands one at a time, even after a failure', async () => {
    let active = 0
    let maxActive = 0
    const device: Device = {
      async call(method) {
        active++
        maxActive = Math.max(maxActive, active)
        await sleep(10)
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
      ['rejected', 'fulfilled', 'rejected'],
    )
  })
})
