import { createHash, timingSafeEqual } from 'node:crypto'
import Fastify, { type FastifyServerOptions } from 'fastify'
import type { Commands } from './commands.ts'
import { DeviceError, DeviceTimeoutError } from './miio.ts'

export interface AppOptions {
  apiToken?: string | undefined
  logger?: FastifyServerOptions['logger']
}

const sha256 = (value: string) => createHash('sha256').update(value).digest()

export function buildApp(
  commands: Commands,
  { apiToken, logger = false }: AppOptions = {}
) {
  const app = Fastify({ logger })

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof DeviceTimeoutError) {
      req.log.warn({ err }, 'Device did not respond')
      return reply.code(504).send({
        statusCode: 504,
        error: 'Gateway Timeout',
        message: 'Device did not respond',
      })
    }
    if (err instanceof DeviceError) {
      req.log.error({ err }, 'Device rejected command')
      return reply.code(502).send({
        statusCode: 502,
        error: 'Bad Gateway',
        message: 'Device rejected command',
      })
    }
    const statusCode = (err as { statusCode?: number }).statusCode ?? 500
    if (statusCode < 500) return reply.code(statusCode).send(err)
    req.log.error({ err }, 'Unhandled error')
    return reply.code(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Internal Server Error',
    })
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
        void reply.code(401).header('www-authenticate', 'Bearer').send({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Invalid or missing API token',
        })
      })
    }

    device.post('/go/bin', async () => {
      await commands.goToBin()
      return { done: true }
    })
    device.post('/go/dock', async () => {
      await commands.dock()
      return { done: true }
    })
    device.get('/status', () => commands.status())
    done()
  })

  return app
}
