import { z } from 'zod'
import { parseJsonc, type Json } from './json-value'

const text = z.string()
const texts = z.array(text)
const optional = <T extends z.ZodType>(schema: T) => schema.nullish().catch(null)

const projectFile = z.object({
  extends: optional(z.union([text.transform((one) => [one]), texts])),
  references: optional(z.array(z.object({ path: text }))),
  files: optional(texts),
  include: optional(texts),
  exclude: optional(texts),
  compilerOptions: optional(
    z.object({ baseUrl: optional(text), paths: optional(z.record(text, texts)) })
  )
})

const packageFile = z.object({
  name: optional(text),
  main: optional(text),
  module: optional(text),
  types: optional(text),
  imports: optional(z.record(text, z.json())),
  exports: optional(z.json())
})

/** The settings in one file that decide which module an import names. */
export type ConfigurationFile =
  | {
      kind: 'project'
      extends: string[]
      references: string[]
      files: string[] | null
      include: string[] | null
      exclude: string[] | null
      baseUrl: string | null
      paths: Record<string, string[]> | null
    }
  | {
      kind: 'package'
      name: string | null
      entries: string[]
      imports: Record<string, Json> | null
      exports: Json
    }
  | { kind: 'unreadable' }

export function isConfigurationPath(relativePath: string): boolean {
  return /(^|\/)(?:(?:ts|js)config(?:\.[^/]+)?|package)\.json$/.test(relativePath)
}

export function readConfigurationFile(relativePath: string, source: string): ConfigurationFile {
  let value: unknown
  try {
    value = parseJsonc(source)
  } catch {
    return { kind: 'unreadable' }
  }
  if (/(^|\/)package\.json$/.test(relativePath)) {
    const file = packageFile.safeParse(value)
    if (!file.success) {
      return { kind: 'unreadable' }
    }
    const { name, main, module, types, imports, exports } = file.data
    return {
      kind: 'package',
      name: name ?? null,
      entries: [module, main, types].filter((entry) => entry != null),
      imports: imports ?? null,
      exports: exports ?? null
    }
  }
  const file = projectFile.safeParse(value)
  if (!file.success) {
    return { kind: 'unreadable' }
  }
  const { references, files, include, exclude, compilerOptions } = file.data
  return {
    kind: 'project',
    extends: file.data.extends ?? [],
    references: references?.map(({ path }) => path) ?? [],
    files: files ?? null,
    include: include ?? null,
    exclude: exclude ?? null,
    baseUrl: compilerOptions?.baseUrl ?? null,
    paths: compilerOptions?.paths ?? null
  }
}
