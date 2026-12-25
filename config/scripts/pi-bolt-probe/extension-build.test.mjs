import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { extensionBuildDigest } from './extension-build.mjs'

let directory
const write = (name, text) => writeFileSync(path.join(directory, name), text)
const digest = () => extensionBuildDigest(path.join(directory, 'entry.mjs'))

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'extension-build-test-'))
  write('entry.mjs', "import { hooks } from './hooks.mjs'\nimport path from 'node:path'\n")
  write('hooks.mjs', "import { name } from './name.mjs'\nexport { entry } from './entry.mjs'\n")
  write('name.mjs', "export const name = 'one'\n")
  write('unrelated.mjs', 'one')
})
afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

it('changes with any file the extension loads, and with nothing else', () => {
  const before = digest()

  write('unrelated.mjs', 'two')
  expect(digest()).toBe(before)
  write('name.mjs', "export const name = 'two'\n")
  expect(digest()).not.toBe(before)
})
