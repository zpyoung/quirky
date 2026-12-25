// This host's trajectory store choice: one 0600 JSON file. Not GlobalSettings, which windows and
// paired clients can read, because it names a port and a folder on this machine.
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  TrajectoryStoreConfigureParams,
  type TrajectoryStoreConfiguration
} from '../../shared/rpc-contract/trajectory-store-params'
import { durableWriteTempPath, writeFileDurable } from '../durable-file-write'

const FILE_NAME = 'settings.json'
const KEY_FILE_NAME = 'api-keys'
// A named role writes and deletes rows but can't administer the server.
const KEY_ROLE = 'quirky_rw'

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code

/** Off when nothing was saved, and off when this build can't read what was. */
export async function readTrajectoryStoreSettings(
  folder: string
): Promise<TrajectoryStoreConfiguration> {
  try {
    const saved: unknown = JSON.parse(await readFile(join(folder, FILE_NAME), 'utf8'))
    return TrajectoryStoreConfigureParams.parse(saved)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) {
      console.warn('[trajectory-store] The saved settings are unreadable, so the store stays off.')
    }
    return { engine: 'none' }
  }
}

export async function saveTrajectoryStoreSettings(
  folder: string,
  configuration: TrajectoryStoreConfiguration
): Promise<void> {
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const path = join(folder, FILE_NAME)
  await writeFileDurable(durableWriteTempPath(path), path, JSON.stringify(configuration), 0o600)
}

export const apiKeyFile = (dataFolder: string): string => join(dataFolder, KEY_FILE_NAME)

/** Creates the data folder and its key on first use. The key only ever leaves for 127.0.0.1. */
export async function ensureApiKey(dataFolder: string): Promise<string> {
  await mkdir(dataFolder, { recursive: true, mode: 0o700 })
  const path = apiKeyFile(dataFolder)
  const created = `${KEY_ROLE}:${randomBytes(32).toString('hex')}\n`
  try {
    await writeFile(path, created, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if (!hasCode(error, 'EEXIST')) {
      throw error
    }
  }
  const lines = (await readFile(path, 'utf8')).split('\n')
  const line = lines.find((entry) => entry.startsWith(`${KEY_ROLE}:`))
  if (!line) {
    throw new Error(`The TrajectDB key file has no ${KEY_ROLE} key.`)
  }
  return line.slice(KEY_ROLE.length + 1).trim()
}
