import { runWorkerCommand } from '../../../plugins/pi-durable/worker/worker-command.mjs'

// The library as published, for comparison. The plugin ships only the guarded entry.
await runWorkerCommand(process.argv.slice(2), { guarded: false })
