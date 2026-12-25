import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'stop-requested.json'

/** The id of a Stop somebody saved and no worker has confirmed; null when none waits. */
export function readSavedStop(directory) {
  try {
    return String(JSON.parse(readFileSync(join(directory, FILE), 'utf8')).stopId)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** Saved before it is sent, so a worker that dies first still leaves it for the next one. */
export function saveStop(directory, stopId) {
  const temporary = join(directory, `${FILE}.${process.pid}`)
  writeFileSync(temporary, JSON.stringify({ stopId }))
  renameSync(temporary, join(directory, FILE))
}

/** Forgets the Stop named `stopId`; a newer one that took its place stays. */
export function clearSavedStop(directory, stopId) {
  if (stopId !== undefined && readSavedStop(directory) === stopId) {
    rmSync(join(directory, FILE), { force: true })
  }
}
