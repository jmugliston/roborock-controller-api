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

export const FAN_SPEEDS = {
  quiet: 101,
  balanced: 102,
  turbo: 103,
  max: 104,
} as const
export type FanSpeed = keyof typeof FAN_SPEEDS

export const WATER_LEVELS = {
  off: 200,
  low: 201,
  medium: 202,
  high: 203,
} as const
export type WaterLevel = keyof typeof WATER_LEVELS

/** Device counter and recommended replacement interval for each consumable. */
const CONSUMABLES = {
  mainBrush: { key: 'main_brush_work_time', lifeHours: 300 },
  sideBrush: { key: 'side_brush_work_time', lifeHours: 200 },
  filter: { key: 'filter_work_time', lifeHours: 150 },
  sensors: { key: 'sensor_dirty_time', lifeHours: 30 },
} as const
export type Consumable = keyof typeof CONSUMABLES
export const CONSUMABLE_NAMES = Object.keys(CONSUMABLES) as Consumable[]

export interface Status {
  state: string
  stateCode: number
  battery: number
  errorCode: number
  fanSpeed: FanSpeed | 'unknown'
  waterLevel: WaterLevel | 'unknown'
  /** Duration of the current or last clean. */
  cleanTimeSeconds: number
  /** Area of the current or last clean. */
  cleanAreaM2: number
}

export interface ConsumableStatus {
  usedHours: number
  remainingPercent: number
}

export type Consumables = Record<Consumable, ConsumableStatus>

export interface Summary {
  totalCleanTimeSeconds: number
  totalCleanAreaM2: number
  cleanCount: number
}

export interface Commands {
  goToBin(): Promise<void>
  dock(): Promise<void>
  startCleaning(): Promise<void>
  pause(): Promise<void>
  spotClean(): Promise<void>
  locate(): Promise<void>
  setFanSpeed(speed: FanSpeed): Promise<void>
  setWaterLevel(level: WaterLevel): Promise<void>
  status(): Promise<Status>
  consumables(): Promise<Consumables>
  resetConsumable(name: Consumable): Promise<void>
  summary(): Promise<Summary>
}

/** Commands succeed with `0` or `['ok']`; anything else is a failure. */
export function assertOk(method: string, result: unknown): void {
  const ok =
    result === 0 ||
    (Array.isArray(result) && result.length === 1 && result[0] === 'ok')
  if (!ok)
    throw new DeviceError(
      `Unexpected result for ${method}: ${JSON.stringify(result)}`,
    )
}

const num = (value: unknown) => (typeof value === 'number' ? value : 0)
const round1 = (value: number) => Math.round(value * 10) / 10
/** mm² as reported by the device to m². */
const toM2 = (mm2: unknown) => round1(num(mm2) / 1_000_000)

function nameOf<K extends string>(
  table: Record<K, number>,
  value: unknown,
): K | 'unknown' {
  const entry = Object.entries(table).find(([, v]) => v === value)
  return entry ? (entry[0] as K) : 'unknown'
}

/** Most read methods wrap their single result object in an array. */
function unwrap(method: string, result: unknown): Record<string, unknown> {
  const raw: unknown = Array.isArray(result) ? result[0] : result
  if (typeof raw !== 'object' || raw === null)
    throw new DeviceError(
      `Unexpected ${method} result: ${JSON.stringify(result)}`,
    )
  return raw as Record<string, unknown>
}

function toStatus(result: unknown): Status {
  const raw = unwrap('get_status', result)
  const { state, battery } = raw
  if (typeof state !== 'number' || typeof battery !== 'number') {
    throw new DeviceError(
      `Unexpected get_status result: ${JSON.stringify(result)}`,
    )
  }
  return {
    state: STATES[state] ?? 'unknown',
    stateCode: state,
    battery,
    errorCode: num(raw.error_code),
    fanSpeed: nameOf(FAN_SPEEDS, raw.fan_power),
    waterLevel: nameOf(WATER_LEVELS, raw.water_box_mode),
    cleanTimeSeconds: num(raw.clean_time),
    cleanAreaM2: toM2(raw.clean_area),
  }
}

function toConsumables(result: unknown): Consumables {
  const raw = unwrap('get_consumable', result)
  const entries = CONSUMABLE_NAMES.map((name) => {
    const { key, lifeHours } = CONSUMABLES[name]
    const usedHours = num(raw[key]) / 3600
    return [
      name,
      {
        usedHours: round1(usedHours),
        remainingPercent: Math.max(
          0,
          Math.round(100 - (usedHours / lifeHours) * 100),
        ),
      },
    ] as const
  })
  return Object.fromEntries(entries) as Consumables
}

/** Older firmware replies `[time, area, count, [...]]`, newer an object. */
function toSummary(result: unknown): Summary {
  if (Array.isArray(result) && typeof result[0] === 'number') {
    const [time, area, count] = result as unknown[]
    return {
      totalCleanTimeSeconds: num(time),
      totalCleanAreaM2: Math.round(num(area) / 1_000_000),
      cleanCount: num(count),
    }
  }
  const raw = unwrap('get_clean_summary', result)
  return {
    totalCleanTimeSeconds: num(raw.clean_time),
    totalCleanAreaM2: Math.round(num(raw.clean_area) / 1_000_000),
    cleanCount: num(raw.clean_count),
  }
}

export function createCommands(
  device: Device,
  bin: { x: number; y: number },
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
  const action = (method: string, params?: unknown[]) =>
    serial(() => send(method, params))
  const read = <T>(method: string, parse: (result: unknown) => T) =>
    serial(async () => parse(await device.call(method)))

  return {
    goToBin: () => action('app_goto_target', [bin.x, bin.y]),
    dock: () =>
      serial(async () => {
        await send('app_stop')
        await send('app_charge')
      }),
    startCleaning: () => action('app_start'),
    pause: () => action('app_pause'),
    spotClean: () => action('app_spot'),
    locate: () => action('find_me'),
    setFanSpeed: (speed) => action('set_custom_mode', [FAN_SPEEDS[speed]]),
    setWaterLevel: (level) =>
      action('set_water_box_custom_mode', [WATER_LEVELS[level]]),
    status: () => read('get_status', toStatus),
    consumables: () => read('get_consumable', toConsumables),
    resetConsumable: (name) =>
      action('reset_consumable', [CONSUMABLES[name].key]),
    summary: () => read('get_clean_summary', toSummary),
  }
}
