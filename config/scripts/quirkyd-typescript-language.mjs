import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  TYPESCRIPT_LANGUAGE_COMPILER,
  TYPESCRIPT_LANGUAGE_DIRECTORY,
  TYPESCRIPT_LANGUAGE_LIBRARIES,
  TYPESCRIPT_LANGUAGE_LICENSES
} from '../../src/shared/quirkyd-artifacts.ts'

/** The compiler language navigation runs, with every lib.*.d.ts in one file the slot can name. */
export function stageQuirkydTypescriptLanguage(root, outputDir) {
  const source = join(root, 'node_modules', 'typescript-api')
  const target = join(outputDir, TYPESCRIPT_LANGUAGE_DIRECTORY)
  mkdirSync(target, { recursive: true })
  copyFileSync(
    join(source, 'lib', TYPESCRIPT_LANGUAGE_COMPILER),
    join(target, TYPESCRIPT_LANGUAGE_COMPILER)
  )
  for (const license of TYPESCRIPT_LANGUAGE_LICENSES) {
    copyFileSync(join(source, license), join(target, license))
  }
  const libraries = readdirSync(join(source, 'lib'))
    .filter((name) => /^lib.*\.d\.ts$/.test(name))
    .sort()
    .map((name) => [name, readFileSync(join(source, 'lib', name), 'utf8')])
  writeFileSync(
    join(target, TYPESCRIPT_LANGUAGE_LIBRARIES),
    JSON.stringify(Object.fromEntries(libraries))
  )
}
