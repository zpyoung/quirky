// The Mercury runtime a host installs and supervises for Avatar and Bots, as its host reports it.

/** The managed runtime id `managedRuntime.*` takes for Mercury; it is no chat agent. */
export const MERCURY_RUNTIME_AGENT = 'mercury' as const

/** The host answers `managedRuntime.*` for MERCURY_RUNTIME_AGENT. Older hosts refuse that id, so
 *  clients show Mercury only where the host lists this. */
export const MERCURY_RUNTIME_CAPABILITY = 'mercury-runtime.v1' as const

/** The wire contract a Mercury owner must enforce before Quirky hands out a lease. */
export const MERCURY_EXECUTION_POLICY_CONTRACT = 'execution-policy-v1' as const
export const MERCURY_EXECUTION_POLICY_VERSION = 1

/** What a managed Mercury build must refuse with `unsupported_capability`: each one runs Python,
 *  reaches outside the pinned release, or calls a model outside a granted turn. */
export const MERCURY_REFUSED_CAPABILITIES = [
  'python_plugins',
  'python_memory',
  'python_cron_scripts',
  'python_host_discovery',
  'plugin_auto_update',
  'plugin_catalog',
  'python_execution',
  'reliquary_memory',
  'unmetered_skill_drafting'
] as const

/** The `runtime.describe` capabilities Quirky understands; an owner's others are never used. */
export const MERCURY_RUNTIME_CAPABILITIES = [
  'session-authority-v1',
  'rust-engine-subset-v1',
  'event-replay-v1',
  'session-recovery-v1',
  'execution-policy-v1',
  'mcp-session-binding-v1',
  'quirky-spend-grant-v1',
  'quirky-native-providers-v1',
  'skill-transfer-v1',
  'memory-notes-v1'
] as const

export type MercuryRuntimeCapability = (typeof MERCURY_RUNTIME_CAPABILITIES)[number]

/** Why the pinned Mercury release can't run on this host; none while it can. */
export type MercuryIncompatibility =
  | 'not-pinned'
  | 'unsupported-platform'
  | 'quirky-too-old'
  | 'wire-contract'
  | 'execution-policy'
  | 'refused-capabilities'
  | 'profile-schema'

export function mercuryIncompatibilityText(reason: MercuryIncompatibility): string {
  switch (reason) {
    case 'not-pinned':
      return 'No signed Mercury release is qualified for this Quirky build yet.'
    case 'unsupported-platform':
      return 'Mercury runs only on Apple silicon Macs.'
    case 'quirky-too-old':
      return 'This Mercury release needs a newer Quirky. Update Quirky to install it.'
    case 'wire-contract':
      return 'This Mercury release speaks a gateway protocol this Quirky does not support.'
    case 'execution-policy':
      return 'This Mercury release does not enforce the execution policy Quirky requires.'
    case 'refused-capabilities':
      return "This Mercury release doesn't turn off everything Quirky can't isolate or meter."
    case 'profile-schema':
      return "This Mercury release can't open the profile data this Quirky keeps."
  }
}
