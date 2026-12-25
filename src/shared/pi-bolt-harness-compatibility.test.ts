import { describe, expect, it } from 'vitest'
import {
  PI_BOLT_CHECK_IDS,
  PI_BOLT_HARNESS_MODULES,
  PiBoltCompatibilityReportSchema,
  piBoltModuleAvailability
} from './pi-bolt-harness-compatibility'

type Checks = Parameters<typeof piBoltModuleAvailability>[0]
type CheckId = (typeof PI_BOLT_CHECK_IDS)[number]

const checksWith = (id: CheckId | null, reason = 'this build has no such hook'): Checks =>
  PI_BOLT_CHECK_IDS.map((checkId) => {
    const check = { id: checkId, title: checkId, model: 'stand-in' as const }
    return checkId === id
      ? { ...check, status: 'unsupported' as const, reason }
      : { ...check, status: 'works' as const }
  })

const unavailable = (checks: Checks) =>
  piBoltModuleAvailability(checks).flatMap(({ id, available }) => (available ? [] : [id]))

const report = (checks: Checks) => ({
  formatVersion: 2,
  piBoltVersion: '1.6.0',
  piVersion: '1.10.0',
  platform: 'darwin-arm64',
  extensionBuild: `sha256:${'0a'.repeat(32)}`,
  checks,
  modules: piBoltModuleAvailability(checks)
})

describe('Pi-Bolt module availability', () => {
  it('turns every module on when every check works', () => {
    expect(unavailable(checksWith(null))).toEqual([])
  })

  it.each([
    ['one-continuation', ['turn-continuation']],
    ['before-start-context', ['turn-context']],
    ['blocked-calls', ['tool-guard']],
    ['extension-tool', ['extension-tools']],
    [
      'change-request',
      ['request-options', 'extension-signed-compaction', 'claude-context-clearing']
    ],
    ['branch-back', ['history-branching', 'branch-after-reopen']],
    ['native-compaction', ['native-compaction']],
    ['extension-signed-compaction', ['extension-signed-compaction']]
  ] as const)('turns off only what needs %s', (check, modules) => {
    expect(unavailable(checksWith(check))).toEqual(modules)
  })

  it('keeps plain chat on whatever happens to the extension', () => {
    const chatChecks = new Set<string>(
      PI_BOLT_HARNESS_MODULES.filter(({ id }) => id === 'chat').flatMap(({ checks }) => checks)
    )
    for (const check of PI_BOLT_CHECK_IDS.filter((id) => !chatChecks.has(id))) {
      expect(unavailable(checksWith(check))).not.toContain('chat')
    }
    expect(unavailable(checksWith('extension-loading'))).not.toContain('native-compaction')
  })

  it('puts every check to use, and only requires modules declared earlier', () => {
    for (const check of PI_BOLT_CHECK_IDS) {
      expect(unavailable(checksWith(check))).not.toEqual([])
    }
    const declared = new Set<string>()
    for (const { id, requires } of PI_BOLT_HARNESS_MODULES) {
      expect(requires.filter((required) => !declared.has(required))).toEqual([])
      declared.add(id)
    }
  })

  it('gives the reason, also to a module that depends on the blocked one', () => {
    const modules = piBoltModuleAvailability(checksWith('branch-back', 'it stayed put'))

    expect(modules.find(({ id }) => id === 'branch-after-reopen')).toEqual({
      id: 'branch-after-reopen',
      available: false,
      blockedBy: [{ check: 'branch-back', status: 'unsupported', reason: 'it stayed put' }]
    })
  })

  it('does not take a check without a result for a working one', () => {
    const checks = checksWith(null).filter(({ id }) => id !== 'one-continuation')

    expect(unavailable(checks)).toEqual(['turn-continuation'])
  })
})

describe('Pi-Bolt compatibility report', () => {
  it('accepts what the probe writes', () => {
    expect(
      PiBoltCompatibilityReportSchema.safeParse(report(checksWith('branch-back')))
    ).toMatchObject({ success: true })
  })

  it.each([
    ['another format version', { formatVersion: 1 }],
    ['an unknown field', { account: 'someone' }],
    ['modules that do not follow from the checks', { modules: [] }],
    ['a check listed twice', { checks: [...checksWith(null), ...checksWith(null)] }]
  ])('refuses %s', (_name, change) => {
    const changed = { ...report(checksWith(null)), ...change }

    expect(PiBoltCompatibilityReportSchema.safeParse(changed).success).toBe(false)
  })
})
