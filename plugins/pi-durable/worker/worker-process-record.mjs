import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'worker-process.json'

/**
 * Names this process for the next host, which has to see it gone before it starts another. Process
 * ids are used again, so the time it started is part of the name.
 */
export function saveWorkerProcess(directory) {
  const temporary = join(directory, `${FILE}.${process.pid}`)
  const startedAt = Math.round(Date.now() - process.uptime() * 1000)
  writeFileSync(temporary, JSON.stringify({ pid: process.pid, startedAt }))
  renameSync(temporary, join(directory, FILE))
}
