import { createHash } from 'node:crypto'
import { QUIRKY_OWNERSHIP_MAP, type OwnershipMap } from '@quirky/plugin-sdk/ownership'

export const MAP_FILE = 'ownership-map.json'
export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
export const original = (path: string) => `// ${path}\n`

/** The reviewed Quirky map over small stand-in files, so product edits can't make it stale. */
export function fixtureMap(): OwnershipMap {
  return {
    ...QUIRKY_OWNERSHIP_MAP,
    revision: 1,
    mechanisms: QUIRKY_OWNERSHIP_MAP.mechanisms.map((mechanism) => ({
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
    ...authority.modules.map(({ path }) => path),
    ...readers.flatMap(({ paths }) => paths)
  ])
