import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'worker-process.json'

/**
 * Names this process for the next host, which has to see it gone before it starts another. Process
 * ids are used again, so the time it started is part of the name. `host` is the one that started
 * it, as that host names itself: while it runs, the session is its to go on with.
 */
export function saveWorkerProcess(directory, host = null) {
  const temporary = join(directory, `${FILE}.${process.pid}`)
  const startedAt = Math.round(Date.now() - process.uptime() * 1000)
  writeFileSync(temporary, JSON.stringify({ pid: process.pid, startedAt, host }))
  renameSync(temporary, join(directory, FILE))
}
