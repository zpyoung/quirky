import { open } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { z } from 'zod'
import type { DnrRulesetIndex } from './indexing/ruleset-index'
import { buildDnrRulesetInSlices } from './rule-compilation/ruleset-builder'
import type { DnrRulesetSource } from './rule-compilation/rule-types'

const MAX_RULESET_FILES = 100
export const MAX_ENABLED_RULESETS = 50
export const MAX_STATIC_RULES = 30_000
const MAX_REGEX_RULES = 1_000
const MAX_RULE_FILE_BYTES = 16 * 1024 * 1024
const ruleFile = z.object({
  id: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => !value.startsWith('_')),
  path: z.string(),
  enabled: z.boolean()
})
const manifestRules = z.object({
  declarative_net_request: z.object({ rule_resources: z.array(z.unknown()) })
})

export type DnrStaticRuleset = {
  source: Extract<DnrRulesetSource, { kind: 'static' }>
  index: DnrRulesetIndex
  ruleCount: number
}

async function readRules(root: string, path: string): Promise<unknown[] | null> {
  if (
    isAbsolute(path) ||
    path.includes('\\') ||
    path.split('/').some((part) => !part || part === '..' || part === '.')
  ) {
    return null
  }
  try {
    // The signed package extractor admits only regular files and directories.
    const file = await open(join(root, path), 'r')
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > MAX_RULE_FILE_BYTES) {
        return null
      }
      const json: unknown = JSON.parse((await file.readFile('utf8')).replace(/^\uFEFF/, ''))
      return Array.isArray(json) && json.length <= MAX_STATIC_RULES ? json : null
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
}

class RetiredRulesBuild extends Error {}

export function listStaticRulesets(raw: unknown) {
  const manifest = manifestRules.safeParse(raw)
  const resources = manifest.success
    ? manifest.data.declarative_net_request.rule_resources.slice(0, MAX_RULESET_FILES)
    : []
  const entries = new Map<string, z.infer<typeof ruleFile> & { manifestIndex: number }>()
  for (const [manifestIndex, entry] of resources.entries()) {
    const file = ruleFile.safeParse(entry)
    if (file.success && !entries.has(file.data.id)) {
      entries.set(file.data.id, { ...file.data, manifestIndex })
    }
  }
  return entries
}

export async function loadEnabledStaticRules(
  extension: Pick<Electron.Extension, 'id' | 'manifest'>,
  root: string,
  admitted: () => boolean,
  selected?: ReadonlySet<string>
): Promise<DnrStaticRuleset[]> {
  const rulesets: DnrStaticRuleset[] = []
  let count = 0
  let regexCount = 0
  let startTime = performance.now()
  for (const { id, path, enabled, manifestIndex } of listStaticRulesets(
    extension.manifest
  ).values()) {
    if (!admitted() || rulesets.length >= MAX_ENABLED_RULESETS || count >= MAX_STATIC_RULES) {
      break
    }
    if (!(selected ? selected.has(id) : enabled)) {
      continue
    }
    const source = { kind: 'static', id, manifestIndex } as const
    const rules = await readRules(root, path)
    if (!admitted()) {
      return []
    }
    if (rules === null) {
      continue
    }
    try {
      const built = await buildDnrRulesetInSlices(
        rules,
        { extensionId: extension.id, source, invalidRules: 'warn' },
        50,
        async () => {
          if (performance.now() - startTime > 8) {
            await setImmediate()
            startTime = performance.now()
          }
          if (!admitted()) {
            throw new RetiredRulesBuild()
          }
        }
      )
      if (
        built.ok &&
        count + built.ruleCount <= MAX_STATIC_RULES &&
        regexCount + built.regexRuleCount <= MAX_REGEX_RULES
      ) {
        rulesets.push({ source, index: built.index, ruleCount: built.ruleCount })
        count += built.ruleCount
        regexCount += built.regexRuleCount
      }
    } catch (error) {
      if (error instanceof RetiredRulesBuild) {
        return []
      }
      throw error
    }
  }
  return rulesets
}
