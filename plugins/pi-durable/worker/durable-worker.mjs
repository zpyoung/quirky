#!/usr/bin/env node
import { runWorkerCommand } from './worker-command.mjs'

await runWorkerCommand(process.argv.slice(2), { guarded: true })
