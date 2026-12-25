import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'

const SOURCE = resolve(import.meta.dirname, '..')
const catalogSchema = z.record(z.string(), z.record(z.string(), z.string()))

/** Every text file of the panel, so a new one is checked too. */
export const TEXT_FILES = readdirSync(import.meta.dirname)
  .filter((name) => /^translations.*\.json$/.test(name))
  .map((name) => ({
    name,
    texts: catalogSchema.parse(JSON.parse(readFileSync(join(import.meta.dirname, name), 'utf8')))
  }))

/** The files of a folder in `src/`, without tests. */
export function sourceFiles(folder: string): string[] {
  return readdirSync(join(SOURCE, folder))
    .filter((name) => !/\.test\.|fixture/.test(name))
    .map((name) => join(SOURCE, folder, name))
}

export function codesIn(paths: readonly string[]): string[] {
  return paths.flatMap((path) =>
    [...readFileSync(path, 'utf8').matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)].map(([, code]) => code)
  )
}

/** Language and code. A refused command says why under a `problem.` key of its own. */
export function codesWithoutText(codes: readonly string[]): string[] {
  const languages = Object.keys(TEXT_FILES[0].texts)
  return languages.flatMap((language) =>
    [...new Set(codes)]
      .filter((code) =>
        TEXT_FILES.every(
          ({ texts }) =>
            !Object.hasOwn(texts[language], `reason.${code}`) &&
            !Object.hasOwn(texts[language], `problem.${code}`)
        )
      )
      .map((code) => `${language}: ${code}`)
  )
}
