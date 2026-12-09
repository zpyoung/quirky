import { open } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { z } from 'zod'
import type { DnrRulesetIndex } from './indexing/ruleset-index'
import { buildDnrRulesetInSlices } from './rule-compilation/ruleset-builder'
import type { DnrRulesetSource } from './rule-compilation/rule-types'

const MAX_RULESET_FILES = 100
const MAX_ENABLED_RULESETS = 50
const MAX_RULES = 30_000
const MAX_REGEX_RULES = 1_000
const MAX_RULE_FILE_BYTES = 16 * 1024 * 1024
const ruleFile = z.object({
  id: z
    .string()
    .min(1)
    .refine((value) => !value.startsWith('_')),
  path: z.string(),
  enabled: z.boolean()
})
const manifestRules = z.object({
  declarative_net_request: z.object({ rule_resources: z.array(z.unknown()) })
})

type StaticRuleset = {
  source: Extract<DnrRulesetSource, { kind: 'static' }>
  index: DnrRulesetIndex
}

async function readRules(root: string, path: string): Promise<unknown[]> {
  if (
    isAbsolute(path) ||
    path.includes('\\') ||
    path.split('/').some((part) => !part || part === '..' || part === '.')
  ) {
    return []
  }
  try {
    // The signed package extractor admits only regular files and directories.
    const file = await open(join(root, path), 'r')
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > MAX_RULE_FILE_BYTES) {
        return []
      }
      const json: unknown = JSON.parse((await file.readFile('utf8')).replace(/^\uFEFF/, ''))
      return Array.isArray(json) && json.length <= MAX_RULES ? json : []
    } finally {
      await file.close()
    }
  } catch {
    return []
  }
}

class RetiredRulesBuild extends Error {}

export async function loadEnabledStaticRules(
  extension: Pick<Electron.Extension, 'id' | 'manifest'>,
  root: string,
  admitted: () => boolean
): Promise<StaticRuleset[]> {
  const manifest = manifestRules.safeParse(extension.manifest)
  if (!manifest.success) {
    return []
  }
  const seen = new Set<string>()
  const rulesets: StaticRuleset[] = []
  let count = 0
  let regexCount = 0
  let startTime = performance.now()
  for (const [
    manifestIndex,
    entry
  ] of manifest.data.declarative_net_request.rule_resources.entries()) {
    if (
      !admitted() ||
      manifestIndex >= MAX_RULESET_FILES ||
      rulesets.length >= MAX_ENABLED_RULESETS ||
      count >= MAX_RULES
    ) {
      break
    }
    const file = ruleFile.safeParse(entry)
    if (!file.success || seen.has(file.data.id)) {
      continue
    }
    const { id, path, enabled } = file.data
    seen.add(id)
    if (!enabled) {
      continue
    }
    const source = { kind: 'static', id, manifestIndex } as const
    const rules = await readRules(root, path)
    if (!admitted()) {
      return []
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
        count + built.ruleCount <= MAX_RULES &&
        regexCount + built.regexRuleCount <= MAX_REGEX_RULES
      ) {
        rulesets.push({ source, index: built.index })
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
