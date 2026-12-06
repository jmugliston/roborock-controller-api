import { Cron } from 'croner'

export interface Config {
  deviceAddress: string
  deviceToken: string
  binTarget: { x: number; y: number }
  /** Cron expression for the scheduled bin run, or undefined when disabled. */
  binSchedule: string | undefined
  /** Bearer token required on device routes, or undefined to leave them open. */
  apiToken: string | undefined
  port: number
  logLevel: string
}

const LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
]

/** Parses and validates the environment, throwing one error that lists every problem. */
export function loadConfig(
  env: Record<string, string | undefined>,
): Readonly<Config> {
  const errors: string[] = []
  const read = (name: string, fallback = '') => env[name]?.trim() || fallback

  const deviceAddress = read('DEVICE_ADDRESS')
  if (!deviceAddress) errors.push('DEVICE_ADDRESS is required')

  const deviceToken = read('DEVICE_TOKEN')
  if (!/^[0-9a-f]{32}$/i.test(deviceToken))
    errors.push('DEVICE_TOKEN must be 32 hex characters')

  const [x, y, ...rest] = read('BIN_TARGET', '0,0').split(',').map(Number)
  if (
    x === undefined ||
    y === undefined ||
    rest.length ||
    !Number.isInteger(x) ||
    !Number.isInteger(y)
  ) {
    errors.push('BIN_TARGET must be two integers, e.g. "25500,25500"')
  }

  const scheduleEnabled = read('BIN_SCHEDULE_ENABLED', 'false')
  if (scheduleEnabled !== 'true' && scheduleEnabled !== 'false') {
    errors.push('BIN_SCHEDULE_ENABLED must be "true" or "false"')
  }
  const cron = read('BIN_SCHEDULE_CRON', '0 7 * * *')
  if (scheduleEnabled === 'true') {
    try {
      new Cron(cron).stop()
    } catch {
      errors.push(`BIN_SCHEDULE_CRON is not a valid cron expression: "${cron}"`)
    }
  }

  const apiToken = read('API_TOKEN') || undefined
  if (apiToken !== undefined && apiToken.length < 32) {
    errors.push(
      'API_TOKEN must be at least 32 characters (try: openssl rand -hex 32)',
    )
  }

  const port = Number(read('PORT', '3000'))
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    errors.push('PORT must be 1-65535')

  const logLevel = read('LOG_LEVEL', 'info')
  if (!LOG_LEVELS.includes(logLevel))
    errors.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}`)

  if (errors.length)
    throw new Error(`Invalid configuration:\n  - ${errors.join('\n  - ')}`)

  return Object.freeze({
    deviceAddress,
    deviceToken,
    binTarget: { x: x ?? 0, y: y ?? 0 },
    binSchedule: scheduleEnabled === 'true' ? cron : undefined,
    apiToken,
    port,
    logLevel,
  })
}
