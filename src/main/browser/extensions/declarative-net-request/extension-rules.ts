import { setImmediate } from 'node:timers/promises'
import type { DnrEngine } from './engine'
import type { DnrRulesetIndex } from './indexing/ruleset-index'
import { readableDnrRules, readDnrRuleJson } from './rule-compilation/rule-schema'
import type { DnrRule } from './rule-compilation/rule-types'
import { buildDnrRulesetInSlices } from './rule-compilation/ruleset-builder'
import type { DnrMatchHistory } from './matched-rules'
import {
  DnrRulesStateFile,
  MAX_DISABLED_STATIC_RULES,
  MAX_DYNAMIC_RULES,
  MAX_SESSION_RULES,
  type DnrRulesState
} from './rules-state-file'
import {
  listStaticRulesets,
  loadEnabledStaticRules,
  MAX_ENABLED_RULESETS,
  MAX_STATIC_RULES,
  type DnrStaticRuleset
} from './static-rulesets'

type Scope = 'dynamic' | 'session'
const MAX_REGEX_RULES = 1_000

export class DnrApiError extends Error {}

export class DnrExtensionRules {
  private queue: Promise<unknown> = Promise.resolve()
  private active = true
  private persisted: DnrRulesState | undefined
  private dynamic: readonly DnrRule[] = []
  private session: readonly DnrRule[] = []
  private enabled = new Map<string, DnrStaticRuleset>()
  private readonly file: DnrRulesStateFile
  private readonly declared: ReturnType<typeof listStaticRulesets>

  constructor(
    private readonly extension: Electron.Extension,
    private readonly root: string,
    storagePath: string | null,
    private readonly engine: DnrEngine,
    private readonly admitted: () => boolean,
    private readonly changed: () => void,
    private readonly cacheSession: (rules: readonly DnrRule[]) => void,
    private readonly readMatches?: (
      filter: Parameters<DnrMatchHistory['read']>[0]
    ) => ReturnType<DnrMatchHistory['read']>
  ) {
    this.file = new DnrRulesStateFile(storagePath, extension.id)
    this.declared = listStaticRulesets(extension.manifest)
  }

  get current(): boolean {
    return this.active && this.admitted()
  }

  private assertCurrent(): void {
    if (!this.current) {
      throw new DnrApiError('The extension is no longer loaded')
    }
  }

  private enqueue<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.queue.then(() => {
      this.assertCurrent()
      return task()
    })
    this.queue = run.catch(() => undefined)
    return run
  }

  load(sessionRules: readonly DnrRule[]): Promise<void> {
    return this.enqueue(async () => {
      try {
        this.persisted = await this.file.read(this.extension.version)
      } catch {
        // A locked keychain must not disable declared static rules or overwrite saved choices.
      }
      const saved = this.persisted?.staticEnabled
      const selected = saved && new Set(saved)
      const staticRules = await loadEnabledStaticRules(
        this.extension,
        this.root,
        () => this.current,
        selected
      )
      this.assertCurrent()
      this.setStatic(staticRules)
      for (const scope of ['dynamic', 'session'] as const) {
        const rules =
          scope === 'dynamic' ? readableDnrRules(this.persisted?.dynamic ?? []) : sessionRules
        if (rules.length) {
          this.setScoped(scope, rules, await this.build(scope, rules))
        }
      }
      this.changed()
    })
  }

  close(): void {
    this.active = false
    this.file.close()
  }

  private async build(scope: Scope, rules: readonly DnrRule[]): Promise<DnrRulesetIndex | null> {
    if (!rules.length) {
      return null
    }
    if (rules.length > (scope === 'dynamic' ? MAX_DYNAMIC_RULES : MAX_SESSION_RULES)) {
      throw new DnrApiError(`Too many ${scope} rules`)
    }
    if (scope === 'dynamic') {
      let modifying = 0
      for (const rule of rules) {
        if (
          (rule.action.type === 'modifyHeaders' || rule.action.type === 'redirect') &&
          ++modifying > MAX_SESSION_RULES
        ) {
          throw new DnrApiError('Dynamic unsafe rule count exceeded.')
        }
      }
    }
    let start = performance.now()
    const built = await buildDnrRulesetInSlices(
      rules,
      { extensionId: this.extension.id, source: { kind: scope }, invalidRules: 'error' },
      50,
      async () => {
        if (performance.now() - start > 8) {
          await setImmediate()
          start = performance.now()
        }
        this.assertCurrent()
      }
    )
    if (!built.ok) {
      throw new DnrApiError(built.error.message)
    }
    if (built.regexRuleCount > MAX_REGEX_RULES) {
      throw new DnrApiError(`Too many regular expression rules in ${scope} ruleset`)
    }
    return built.index
  }

  private setScoped(scope: Scope, rules: readonly DnrRule[], index: DnrRulesetIndex | null): void {
    this.assertCurrent()
    this[scope] = rules
    this.engine.setRuleset(this.extension.id, { kind: scope }, index)
  }

  private setStatic(rulesets: DnrStaticRuleset[]): void {
    const next = new Map(rulesets.map((rule) => [rule.source.id, rule]))
    const id = this.extension.id
    for (const [key, rule] of this.enabled) {
      if (!next.has(key)) {
        this.engine.setRuleset(id, rule.source, null)
      }
    }
    const disabled = new Map(this.persisted?.staticDisabled)
    for (const rule of rulesets) {
      this.engine.setRuleset(id, rule.source, rule.index)
      this.engine.setDisabledStaticRuleIds(id, rule.source.id, disabled.get(rule.source.id) ?? [])
    }
    this.enabled = next
  }

  private async save(
    update: Partial<Pick<DnrRulesState, 'dynamic' | 'staticEnabled' | 'staticDisabled'>>
  ): Promise<void> {
    this.assertCurrent()
    if (!this.persisted) {
      throw new DnrApiError('Could not read saved extension rules')
    }
    const next = { ...this.persisted, ...update }
    try {
      await this.file.write(next)
    } catch {
      throw new DnrApiError('Could not persist extension rules in this profile')
    }
    this.assertCurrent()
    this.persisted = next
  }

  getRules(scope: Scope, ids?: readonly number[]): Promise<readonly DnrRule[]> {
    return this.enqueue(() => {
      if (!ids) {
        return this[scope]
      }
      const wanted = new Set(ids)
      return this[scope].filter(({ id }) => wanted.has(id))
    })
  }

  updateRules(
    scope: Scope,
    remove: readonly number[],
    additions: readonly unknown[]
  ): Promise<void> {
    return this.enqueue(async () => {
      const removed = new Set(remove)
      const rules = this[scope].filter(({ id }) => !removed.has(id))
      const seen = new Set(rules.map(({ id }) => id))
      for (const [index, entry] of additions.entries()) {
        const result = readDnrRuleJson(entry)
        if (!result.ok) {
          throw new DnrApiError(`Could not parse rule at index ${index}: ${result.message}`)
        }
        const rule = result.rule
        if (seen.has(rule.id)) {
          throw new DnrApiError(`Duplicate rule ID: ${rule.id}`)
        }
        seen.add(rule.id)
        rules.push(rule)
      }
      const index = await this.build(scope, rules)
      if (scope === 'dynamic') {
        await this.save({ dynamic: rules })
      }
      this.setScoped(scope, rules, index)
      if (scope === 'session') {
        this.cacheSession(rules)
      }
      this.changed()
    })
  }

  getEnabledRulesets(): Promise<string[]> {
    return this.enqueue(() => Array.from(this.enabled.keys()))
  }

  getAvailableStaticRuleCount(): Promise<number> {
    return this.enqueue(() => {
      let available = MAX_STATIC_RULES
      for (const ruleset of this.enabled.values()) {
        available -= ruleset.ruleCount
      }
      return available
    })
  }

  getMatchedRules(
    filter: Parameters<DnrMatchHistory['read']>[0]
  ): ReturnType<DnrMatchHistory['read']> {
    this.assertCurrent()
    if (!this.readMatches) {
      throw new DnrApiError('The declarativeNetRequestFeedback permission is required')
    }
    return this.readMatches(filter)
  }

  updateEnabledRulesets(enable: readonly string[], disable: readonly string[]): Promise<void> {
    return this.enqueue(async () => {
      const selected = new Set(this.enabled.keys())
      for (const id of disable) {
        this.requireRuleset(id)
        selected.delete(id)
      }
      for (const id of enable) {
        this.requireRuleset(id)
        selected.add(id)
      }
      if (selected.size > MAX_ENABLED_RULESETS) {
        throw new DnrApiError('Too many enabled static rulesets')
      }
      const next = await loadEnabledStaticRules(
        this.extension,
        this.root,
        () => this.current,
        selected
      )
      this.assertCurrent()
      if (next.length !== selected.size) {
        throw new DnrApiError('Could not enable static rulesets within the profile limits')
      }
      await this.save({ staticEnabled: [...selected] })
      this.setStatic(next)
      this.changed()
    })
  }

  getDisabledRuleIds(id: string): Promise<number[]> {
    return this.enqueue(() => {
      this.requireRuleset(id)
      return this.persisted?.staticDisabled.find(([key]) => key === id)?.[1] ?? []
    })
  }

  updateStaticRules(
    id: string,
    enable: readonly number[],
    disable: readonly number[]
  ): Promise<void> {
    return this.enqueue(async () => {
      this.requireRuleset(id)
      const staticDisabled = new Map(this.persisted?.staticDisabled)
      const disabled = new Set(staticDisabled.get(id))
      for (const ruleId of enable) {
        disabled.delete(ruleId)
      }
      for (const ruleId of disable) {
        disabled.add(ruleId)
      }
      staticDisabled.set(id, [...disabled])
      if (
        [...staticDisabled.values()].reduce((sum, rules) => sum + rules.length, 0) >
        MAX_DISABLED_STATIC_RULES
      ) {
        throw new DnrApiError('Too many disabled static rules')
      }
      await this.save({ staticDisabled: [...staticDisabled] })
      this.engine.setDisabledStaticRuleIds(this.extension.id, id, disabled)
      this.changed()
    })
  }

  private requireRuleset(id: string): void {
    if (!this.declared.has(id)) {
      throw new DnrApiError('Unknown static ruleset')
    }
  }
}
