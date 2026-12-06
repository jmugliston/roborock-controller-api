import { Cron } from 'croner'
import { createCommands } from './commands.ts'
import { loadConfig, type Config } from './config.ts'
import { buildApp } from './http.ts'
import { createDevice } from './miio.ts'

let config: Readonly<Config>
try {
  config = loadConfig(process.env)
} catch (err) {
  console.error((err as Error).message)
  process.exit(1)
}

const commands = createCommands(
  createDevice(config.deviceAddress, config.deviceToken),
  config.binTarget,
)
const app = buildApp(commands, {
  apiToken: config.apiToken,
  logger: { level: config.logLevel, redact: ['req.headers.authorization'] },
})

if (!config.apiToken)
  app.log.warn('API_TOKEN is not set: device routes are unauthenticated')

const binJob = config.binSchedule
  ? new Cron(config.binSchedule, async () => {
      try {
        await commands.goToBin()
        app.log.info('Scheduled bin run sent')
      } catch (err) {
        app.log.error({ err }, 'Scheduled bin run failed')
      }
    })
  : undefined
if (binJob) app.log.info({ next: binJob.nextRun() }, 'Bin schedule enabled')

async function shutdown(signal: string) {
  app.log.info({ signal }, 'Shutting down')
  binJob?.stop()
  await app.close()
  process.exit(0)
}
process.once('SIGTERM', () => void shutdown('SIGTERM'))
process.once('SIGINT', () => void shutdown('SIGINT'))
process.on('unhandledRejection', (err) => {
  app.log.fatal({ err }, 'Unhandled rejection')
  process.exit(1)
})

try {
  await app.listen({ host: '0.0.0.0', port: config.port })
} catch (err) {
  app.log.fatal({ err }, 'Failed to start server')
  process.exit(1)
}
