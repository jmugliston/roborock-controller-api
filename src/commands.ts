import { DeviceError, type Device } from './miio.ts'

const STATES: Record<number, string> = {
  1: 'initiating',
  2: 'charger-offline',
  3: 'waiting',
  5: 'cleaning',
  6: 'returning',
  8: 'charging',
  9: 'charging-error',
  10: 'paused',
  11: 'spot-cleaning',
  12: 'error',
  13: 'shutting-down',
  14: 'updating',
  15: 'docking',
  16: 'going-to-target',
  17: 'zone-cleaning',
  100: 'full',
}

export interface Status {
  state: string
  stateCode: number
  battery: number
  errorCode: number
}

export interface Commands {
  goToBin(): Promise<void>
  dock(): Promise<void>
  status(): Promise<Status>
}

/** Commands succeed with `0` or `['ok']`; anything else is a failure. */
export function assertOk(method: string, result: unknown): void {
  const ok =
    result === 0 ||
    (Array.isArray(result) && result.length === 1 && result[0] === 'ok')
  if (!ok)
    throw new DeviceError(
      `Unexpected result for ${method}: ${JSON.stringify(result)}`
    )
}

function toStatus(result: unknown): Status {
  const raw: unknown = Array.isArray(result) ? result[0] : undefined
  if (typeof raw !== 'object' || raw === null) {
    throw new DeviceError(
      `Unexpected get_status result: ${JSON.stringify(result)}`
    )
  }
  const { state, battery, error_code } = raw as Record<string, unknown>
  if (typeof state !== 'number' || typeof battery !== 'number') {
    throw new DeviceError(
      `Unexpected get_status result: ${JSON.stringify(result)}`
    )
  }
  return {
    state: STATES[state] ?? 'unknown',
    stateCode: state,
    battery,
    errorCode: typeof error_code === 'number' ? error_code : 0,
  }
}

export function createCommands(
  device: Device,
  bin: { x: number; y: number }
): Commands {
  // Run one command at a time so HTTP requests and the schedule never interleave on the robot.
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task)
    queue = run.catch(() => undefined)
    return run
  }
  const send = async (method: string, params?: unknown[]) => {
    assertOk(method, await device.call(method, params))
  }

  return {
    goToBin: () => serial(() => send('app_goto_target', [bin.x, bin.y])),
    dock: () =>
      serial(async () => {
        await send('app_stop')
        await send('app_charge')
      }),
    status: () => serial(async () => toStatus(await device.call('get_status'))),
  }
}
