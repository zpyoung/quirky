import { randomUUID } from 'node:crypto'
import { rename, writeFile } from 'node:fs/promises'
import { botSoulPath } from '../bots/bot-home'

/** Writes a Mercury profile's SOUL.md whole, readable only by its owner. */
export async function writeMercurySoul(dataDir: string, text: string): Promise<void> {
  const path = botSoulPath(dataDir)
  const temporary = `${path}.${randomUUID()}`
  await writeFile(temporary, text, { mode: 0o600 })
  await rename(temporary, path)
}
