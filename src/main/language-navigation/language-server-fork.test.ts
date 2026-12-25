import { join } from 'node:path'
import { expect, it } from 'vitest'
import { typescriptDirectory } from './language-server-fork'

const UNPACKED =
  '/Quirky.app/Contents/Resources/app.asar.unpacked/out/main/language-server-entry.js'

it.each([
  [
    'the packaged app',
    UNPACKED,
    '/Quirky.app/Contents/Resources',
    '/Quirky.app/Contents/Resources/typescript-language'
  ],
  [
    'a server slot',
    '/srv/quirkyd/language-server-entry.js',
    undefined,
    '/srv/quirkyd/typescript-language'
  ],
  [
    'a development build',
    '/code/quirky/out/main/language-server-entry.js',
    '/code/quirky/node_modules/electron/dist/Electron.app/Contents/Resources',
    '/code/quirky/node_modules/typescript-api/lib'
  ],
  ['an install without a compiler', '/srv/old/language-server-entry.js', undefined, null]
])('finds the compiler of %s', (_name, entry, resources, expected) => {
  const exists = (path: string) => expected !== null && path === join(expected, 'typescript.js')
  expect(typescriptDirectory(entry, resources, exists)).toBe(expected)
})
