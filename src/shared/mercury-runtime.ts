// The Mercury runtime a host installs and supervises for Avatar and Bots, as its host reports it.

/** The managed runtime id `managedRuntime.*` takes for Mercury; it is no chat agent. */
export const MERCURY_RUNTIME_AGENT = 'mercury' as const

/** The host answers `managedRuntime.*` for MERCURY_RUNTIME_AGENT. Older hosts refuse that id, so
 *  clients show Mercury only where the host lists this. */
export const MERCURY_RUNTIME_CAPABILITY = 'mercury-runtime.v1' as const

/** The wire contract a Mercury owner must enforce before Quirky hands out a lease. */
export const MERCURY_EXECUTION_POLICY_CONTRACT = 'execution-policy-v1' as const
export const MERCURY_EXECUTION_POLICY_VERSION = 1

/** Why the pinned Mercury release can't run on this host; none while it can. */
export type MercuryIncompatibility =
  | 'not-pinned'
  | 'unsupported-platform'
  | 'quirky-too-old'
  | 'wire-contract'
  | 'execution-policy'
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
    case 'profile-schema':
      return "This Mercury release can't open the profile data this Quirky keeps."
  }
}
