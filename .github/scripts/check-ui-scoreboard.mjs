import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const inventory = JSON.parse(readFileSync('config/ui-scoreboard.json', 'utf8'))
const mobileRenderSpec = /^config\/scripts\/mobile-web-app-[a-z0-9-]+-render\.test\.mjs$/
const tracked = new Set(
  execFileSync(
    'git',
    [
      'ls-files',
      '-z',
      '--',
      'tests/e2e/',
      ':(glob)config/scripts/mobile-web-app-*-render.test.mjs'
    ],
    { encoding: 'utf8' }
  ).split('\0')
)
const keys = ['artifacts', 'id', 'runId', 'sourceSha', 'specs']
const seen = new Set()

function validSet(items, isValid) {
  return (
    Array.isArray(items) &&
    items.length > 0 &&
    items.every((item) => typeof item === 'string' && isValid(item)) &&
    new Set(items).size === items.length
  )
}

if (
  inventory?.schemaVersion !== 1 ||
  !Array.isArray(inventory.entries) ||
  !inventory.entries.length
) {
  throw new Error('UI scoreboard requires schemaVersion 1 and at least one entry')
}
for (const entry of inventory.entries) {
  if (
    !entry ||
    Object.keys(entry).sort().join(',') !== keys.join(',') ||
    typeof entry.id !== 'string' ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id) ||
    seen.has(entry.id) ||
    typeof entry.sourceSha !== 'string' ||
    !/^[a-f0-9]{40}$/.test(entry.sourceSha) ||
    !Number.isSafeInteger(entry.runId) ||
    entry.runId < 1 ||
    !validSet(
      entry.specs,
      (file) =>
        tracked.has(file) &&
        ((file.startsWith('tests/e2e/') && file.endsWith('.spec.ts')) ||
          mobileRenderSpec.test(file))
    ) ||
    !validSet(entry.artifacts, (name) => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name))
  ) {
    throw new Error(`Invalid UI scoreboard entry: ${JSON.stringify(entry)}`)
  }
  seen.add(entry.id)
}
console.log(`Checked ${seen.size} UI scoreboard entries.`)
