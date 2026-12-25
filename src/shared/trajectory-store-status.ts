import { z } from 'zod'
import { openEnum } from './zod-salvage'

/** `unavailable` also covers a host too old to have a store. */
const STATES = [
  'disabled',
  'connecting',
  'ready',
  'incompatible',
  'degraded',
  'unavailable'
] as const

const REASONS = [
  'executable_missing',
  'version_unsupported',
  'authentication_off',
  'credentials_rejected',
  'port_conflict',
  'owned_elsewhere',
  'not_running',
  'start_failed',
  'server_stopped',
  'capability_failed',
  'request_failed',
  'request_timeout',
  'host_too_old',
  'unknown'
] as const

/** What a canary trace proved on the connected instance, never what its documentation says. */
const CAPABILITIES = ['otlp-ingest', 'scoped-read', 'trajectory-predicate', 'scoped-purge'] as const

export type TrajectoryStoreReason = (typeof REASONS)[number]
export type TrajectoryStoreCapability = (typeof CAPABILITIES)[number]

/** Goes to paired clients, so it never names a port, path, process or key. */
export const TrajectoryStoreStatusSchema = z.object({
  state: openEnum(STATES, 'unavailable'),
  reason: openEnum(REASONS, 'unknown').nullable(),
  engine: z.string().max(64).nullable(),
  version: z.string().max(64).nullable(),
  capabilities: z
    .array(z.string())
    .transform((names) => CAPABILITIES.filter((capability) => names.includes(capability)))
})

export type TrajectoryStoreStatus = z.output<typeof TrajectoryStoreStatusSchema>

/** What a peer that has no trajectory store at all is shown as. */
export const TRAJECTORY_STORE_HOST_TOO_OLD: TrajectoryStoreStatus = {
  state: 'unavailable',
  reason: 'host_too_old',
  engine: null,
  version: null,
  capabilities: []
}
