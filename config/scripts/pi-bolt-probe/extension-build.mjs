import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const RELATIVE_IMPORT = /\bfrom '(\.\.?\/[^']+)'/g

function importedFiles(file, found = new Set()) {
  if (!found.has(file)) {
    found.add(file)
    for (const [, target] of readFileSync(file, 'utf8').matchAll(RELATIVE_IMPORT)) {
      importedFiles(path.resolve(path.dirname(file), target), found)
    }
  }
  return found
}

/** A digest of the extension's entry file and everything it imports, so a changed build shows. */
export function extensionBuildDigest(entry) {
  const digest = createHash('sha256')
  for (const file of [...importedFiles(entry)].toSorted()) {
    digest.update(`${path.relative(path.dirname(entry), file)}\0`)
    digest.update(readFileSync(file)).update('\0')
  }
  return `sha256:${digest.digest('hex')}`
}
