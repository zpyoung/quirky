import { z } from 'zod'

/** A reader that sees another value must probe again rather than guess at the shape. */
export const PI_BOLT_COMPATIBILITY_FORMAT_VERSION = 2 as const

/** Every check a complete probe run reports, in run order. */
export const PI_BOLT_CHECK_IDS = [
  'versions',
  'plain-chat',
  'extension-loading',
  'missing-hook',
  'save-before-edit',
  'block-edit',
  'broken-extension',
  'trim-output',
  'branch-back',
  'close-and-reopen',
  'process-restart',
  'change-request',
  'before-start-context',
  'tool-attribution',
  'tool-selection',
  'parallel-edits',
  'blocked-calls',
  'extension-tool',
  'one-continuation',
  'cancellation',
  'settled-order',
  'native-compaction',
  'native-signed-compaction',
  'extension-signed-compaction',
  'claude-5-6-model',
  'context-clearing',
  'signed-compaction'
] as const

type PiBoltCheckId = (typeof PI_BOLT_CHECK_IDS)[number]

/**
 * What each harness module needs. A module is available only when all its checks work and every
 * module it requires is available. `hooks` are the ones the module cannot do without, so losing a
 * hook turns off the modules that list it, whatever requires those, and nothing else.
 */
export const PI_BOLT_HARNESS_MODULES = [
  { id: 'chat', requires: [], hooks: [], checks: ['versions', 'plain-chat'] },
  {
    id: 'managed-extension',
    requires: ['chat'],
    hooks: [],
    checks: ['extension-loading', 'missing-hook']
  },
  {
    id: 'turn-context',
    requires: ['managed-extension'],
    hooks: ['before_agent_start'],
    checks: ['before-start-context']
  },
  {
    id: 'tool-trace',
    requires: ['managed-extension'],
    hooks: ['tool_call', 'tool_execution_start', 'tool_execution_end'],
    checks: ['tool-attribution', 'broken-extension']
  },
  {
    id: 'edit-undo',
    requires: ['managed-extension'],
    hooks: ['tool_call', 'tool_result'],
    checks: ['save-before-edit', 'parallel-edits', 'broken-extension']
  },
  {
    id: 'tool-guard',
    requires: ['managed-extension'],
    hooks: ['tool_call'],
    checks: ['block-edit', 'blocked-calls', 'broken-extension']
  },
  {
    id: 'extension-tools',
    requires: ['managed-extension'],
    hooks: [],
    checks: ['extension-tool']
  },
  {
    id: 'output-trimming',
    requires: ['managed-extension'],
    hooks: ['tool_result'],
    checks: ['trim-output']
  },
  {
    id: 'tool-selection',
    requires: ['managed-extension'],
    hooks: [],
    checks: ['tool-selection']
  },
  {
    id: 'turn-continuation',
    requires: ['managed-extension'],
    hooks: ['agent_before_settle'],
    checks: ['one-continuation']
  },
  {
    id: 'turn-settlement',
    requires: ['managed-extension'],
    hooks: ['agent_end', 'agent_settled'],
    checks: ['cancellation', 'settled-order']
  },
  {
    id: 'session-resume',
    requires: ['managed-extension'],
    hooks: ['session_start'],
    checks: ['process-restart']
  },
  {
    id: 'history-branching',
    requires: ['managed-extension'],
    hooks: [],
    checks: ['branch-back']
  },
  {
    id: 'branch-after-reopen',
    requires: ['history-branching', 'session-resume'],
    hooks: [],
    checks: ['close-and-reopen']
  },
  {
    id: 'request-options',
    requires: ['managed-extension'],
    hooks: ['before_provider_request'],
    checks: ['change-request']
  },
  { id: 'native-compaction', requires: ['chat'], hooks: [], checks: ['native-compaction'] },
  {
    id: 'native-signed-compaction',
    requires: ['chat'],
    hooks: [],
    checks: ['native-signed-compaction']
  },
  {
    id: 'extension-signed-compaction',
    requires: ['request-options'],
    hooks: ['provider_stream_event'],
    checks: ['extension-signed-compaction', 'signed-compaction']
  },
  { id: 'claude-model', requires: ['chat'], hooks: [], checks: ['claude-5-6-model'] },
  {
    id: 'claude-context-clearing',
    requires: ['request-options'],
    hooks: ['provider_stream_event'],
    checks: ['context-clearing']
  }
] as const satisfies readonly {
  id: string
  requires: readonly string[]
  hooks: readonly string[]
  checks: readonly PiBoltCheckId[]
}[]

const CheckIdentitySchema = z.strictObject({
  id: z.enum(PI_BOLT_CHECK_IDS),
  title: z.string().min(1),
  model: z.enum(['none', 'stand-in', 'claude'])
})

const CheckResultSchema = z.discriminatedUnion('status', [
  CheckIdentitySchema.extend({ status: z.literal('works') }),
  CheckIdentitySchema.extend({
    status: z.literal('does-not-work'),
    expected: z.string().min(1),
    actual: z.string().min(1)
  }),
  CheckIdentitySchema.extend({ status: z.literal('unsupported'), reason: z.string().min(1) }),
  CheckIdentitySchema.extend({ status: z.literal('skipped'), reason: z.string().min(1) }),
  CheckIdentitySchema.extend({ status: z.literal('could-not-check'), reason: z.string().min(1) })
])

type PiBoltCheckResult = z.infer<typeof CheckResultSchema>

const ModuleBlockSchema = z.strictObject({
  check: z.enum(PI_BOLT_CHECK_IDS),
  status: z.enum(['does-not-work', 'unsupported', 'skipped', 'could-not-check']),
  reason: z.string().min(1)
})

type ModuleBlock = z.infer<typeof ModuleBlockSchema>

const PI_BOLT_HARNESS_MODULE_IDS = PI_BOLT_HARNESS_MODULES.map(({ id }) => id)

const ModuleAvailabilitySchema = z.discriminatedUnion('available', [
  z.strictObject({ id: z.enum(PI_BOLT_HARNESS_MODULE_IDS), available: z.literal(true) }),
  z.strictObject({
    id: z.enum(PI_BOLT_HARNESS_MODULE_IDS),
    available: z.literal(false),
    blockedBy: z.array(ModuleBlockSchema).min(1)
  })
])

type PiBoltModuleAvailability = z.infer<typeof ModuleAvailabilitySchema>

function blockFrom(
  check: PiBoltCheckId,
  result: PiBoltCheckResult | undefined
): ModuleBlock | null {
  if (!result) {
    return { check, status: 'could-not-check', reason: 'the probe recorded no result' }
  }
  if (result.status === 'works') {
    return null
  }
  const reason =
    result.status === 'does-not-work'
      ? `expected: ${result.expected}; got: ${result.actual}`
      : result.reason
  return { check, status: result.status, reason }
}

/** Whether each module can be enabled, and every check that stands in the way of one that cannot. */
export function piBoltModuleAvailability(
  checks: readonly PiBoltCheckResult[]
): PiBoltModuleAvailability[] {
  const results = new Map(checks.map((check) => [check.id, check]))
  const blocks = new Map<string, ModuleBlock[]>()
  return PI_BOLT_HARNESS_MODULES.map(({ id, requires, checks: needed }) => {
    // a required module is always declared before the ones that need it
    const inherited = requires.flatMap((required) => blocks.get(required) ?? [])
    const own = needed.flatMap((check) => blockFrom(check, results.get(check)) ?? [])
    const blockedBy = [
      ...new Map([...inherited, ...own].map((block) => [block.check, block])).values()
    ]
    blocks.set(id, blockedBy)
    return blockedBy.length === 0 ? { id, available: true } : { id, available: false, blockedBy }
  })
}

/** What the probe found out about one Pi-Bolt build on one platform. */
export const PiBoltCompatibilityReportSchema = z
  .strictObject({
    formatVersion: z.literal(PI_BOLT_COMPATIBILITY_FORMAT_VERSION),
    piBoltVersion: z.string().min(1),
    piVersion: z.string().min(1),
    platform: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)+$/),
    extensionBuild: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    checks: z.array(CheckResultSchema),
    modules: z.array(ModuleAvailabilitySchema)
  })
  .refine(({ checks }) => new Set(checks.map(({ id }) => id)).size === checks.length, {
    path: ['checks'],
    message: 'a check is listed twice'
  })
  .refine(
    ({ checks, modules }) =>
      JSON.stringify(modules) === JSON.stringify(piBoltModuleAvailability(checks)),
    { path: ['modules'], message: 'the modules do not follow from the checks' }
  )
