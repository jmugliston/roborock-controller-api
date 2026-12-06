import { createHash, timingSafeEqual } from 'node:crypto'
import { STATUS_CODES } from 'node:http'
import Fastify, { type FastifyReply, type FastifyServerOptions } from 'fastify'
import {
  CONSUMABLE_NAMES,
  FAN_SPEEDS,
  WATER_LEVELS,
  type Commands,
  type Consumable,
  type FanSpeed,
  type WaterLevel,
} from './commands.ts'
import { DeviceError, DeviceTimeoutError } from './miio.ts'

interface AppOptions {
  apiToken?: string | undefined
  logger?: FastifyServerOptions['logger']
}

const sha256 = (value: string) => createHash('sha256').update(value).digest()

const sendError = (reply: FastifyReply, statusCode: number, message: string) =>
  reply
    .code(statusCode)
    .send({ statusCode, error: STATUS_CODES[statusCode], message })

/** JSON schema for an object with one required property limited to `values`. */
const enumBody = (key: string, values: readonly string[]) => ({
  type: 'object',
  required: [key],
  properties: { [key]: { type: 'string', enum: values } },
})

export function buildApp(
  commands: Commands,
  { apiToken, logger = false }: AppOptions = {},
) {
  const app = Fastify({ logger })

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof DeviceTimeoutError) {
      req.log.warn({ err }, 'Device did not respond')
      return sendError(reply, 504, 'Device did not respond')
    }
    if (err instanceof DeviceError) {
      req.log.error({ err }, 'Device rejected command')
      return sendError(reply, 502, 'Device rejected command')
    }
    const statusCode = (err as { statusCode?: number }).statusCode ?? 500
    if (statusCode < 500) return reply.code(statusCode).send(err)
    req.log.error({ err }, 'Unhandled error')
    return sendError(reply, 500, 'Internal Server Error')
  })

  app.get('/', () => 'Roborock controller API')

  // Liveness only: deliberately does not contact the vacuum, so a robot that is
  // switched off doesn't make the container unhealthy and trigger restarts.
  app.get('/healthcheck', { logLevel: 'silent' }, () => ({ ok: true }))

  // Routes that talk to the vacuum, protected by the API token when one is configured.
  void app.register((device, _opts, done) => {
    if (apiToken) {
      const expected = sha256(apiToken)
      device.addHook('onRequest', (req, reply, next) => {
        const [scheme, token] = (req.headers.authorization ?? '').split(' ')
        if (
          scheme?.toLowerCase() === 'bearer' &&
          token &&
          timingSafeEqual(sha256(token), expected)
        ) {
          next()
          return
        }
        void sendError(
          reply.header('www-authenticate', 'Bearer'),
          401,
          'Invalid or missing API token',
        )
      })
    }

    /** POST route that runs a command and replies once the vacuum accepts it. */
    const action = (url: string, run: () => Promise<void>) =>
      device.post(url, async () => {
        await run()
        return { done: true }
      })
    action('/go/bin', () => commands.goToBin())
    action('/go/dock', () => commands.dock())
    action('/clean/start', () => commands.startCleaning())
    action('/clean/pause', () => commands.pause())
    action('/clean/spot', () => commands.spotClean())
    action('/locate', () => commands.locate())

    device.put<{ Body: { speed: FanSpeed } }>(
      '/fan-speed',
      { schema: { body: enumBody('speed', Object.keys(FAN_SPEEDS)) } },
      async (req) => {
        await commands.setFanSpeed(req.body.speed)
        return { done: true }
      },
    )
    device.put<{ Body: { level: WaterLevel } }>(
      '/water-level',
      { schema: { body: enumBody('level', Object.keys(WATER_LEVELS)) } },
      async (req) => {
        await commands.setWaterLevel(req.body.level)
        return { done: true }
      },
    )
    device.post<{ Params: { name: Consumable } }>(
      '/consumables/:name/reset',
      { schema: { params: enumBody('name', CONSUMABLE_NAMES) } },
      async (req) => {
        await commands.resetConsumable(req.params.name)
        return { done: true }
      },
    )

    device.get('/status', () => commands.status())
    device.get('/consumables', () => commands.consumables())
    device.get('/summary', () => commands.summary())
    done()
  })

  return app
}
