import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'

/** The host id the avatar's own host uses in targets, items and scopes. */
export const AVATAR_LOCAL_HOST_ID = LOCAL_EXECUTION_HOST_ID

/** An RPC call the avatar made that failed. `unreachable` means the owner host never answered. */
export class AvatarRpcCallError extends Error {
  readonly code: string
  readonly unreachable: boolean
  readonly data: unknown

  constructor(
    code: string,
    message: string,
    options: { unreachable?: boolean; data?: unknown } = {}
  ) {
    super(message)
    this.name = 'AvatarRpcCallError'
    this.code = code
    this.unreachable = options.unreachable ?? false
    this.data = options.data
  }
}

/**
 * How the avatar reaches methods: in-process on its own host with the `avatar` caller, or on a
 * saved paired host. `call` throws `AvatarRpcCallError` on a failed result.
 */
export type AvatarRpcPort = {
  call(hostId: string, method: string, params: unknown, pairingRevision?: number): Promise<unknown>
  /** True for a saved paired runtime environment's host id. */
  isPairedHost(hostId: string): boolean
  /** Host ids of every saved paired runtime environment. */
  pairedHostIds(): string[]
  /** Current routing identity, or null if this port cannot establish an active pairing. */
  pairedWorkspaceHost?(hostId: string): { revision: number; replaced: boolean } | null
}

const NOT_FOUND_CODES: ReadonlySet<string> = new Set([
  'not_found',
  'selector_not_found',
  'loop_not_found',
  'watcher_not_found',
  'workstream_not_found'
])

/** True when the read failed because its target no longer exists. */
export function isAvatarNotFoundError(error: unknown): boolean {
  return error instanceof AvatarRpcCallError && NOT_FOUND_CODES.has(error.code)
}

export function isLocalAvatarHost(hostId: string): boolean {
  return hostId === AVATAR_LOCAL_HOST_ID
}
