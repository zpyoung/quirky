import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { OwnershipMap } from '@quirky/plugin-sdk/ownership'

export const MAP_FILE = 'ownership-map.json'
export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
export const original = (file: string) => `// ${file}\n`

/** The reviewed Quirky map over small stand-in files, so product edits can't make it stale. */
export function fixtureMap(): OwnershipMap {
  const reviewed: OwnershipMap = JSON.parse(
    readFileSync(path.join(process.cwd(), 'config', 'ownership-map.json'), 'utf8')
  )
  return {
    ...reviewed,
    revision: 1,
    mechanisms: reviewed.mechanisms.map((mechanism) => ({
      ...mechanism,
      authority: {
        ...mechanism.authority,
        modules: mechanism.authority.modules.map((module) => ({
          ...module,
          digest: sha256(original(module.path))
        }))
      }
    }))
  }
}

export const mappedFiles = (map: OwnershipMap) =>
  map.mechanisms.flatMap(({ authority, readers }) => [
    ...authority.modules.map((module) => module.path),
    ...readers.flatMap(({ paths }) => paths)
  ])
