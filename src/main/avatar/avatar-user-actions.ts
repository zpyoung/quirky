import type { AvatarLogEntry } from '../../shared/avatar/avatar-types'
import type { RpcContext } from '../runtime/rpc/core'
import { hasUserTransportProvenance } from '../runtime/rpc/user-transport-provenance'
import { AVATAR_LOCAL_HOST_ID, type AvatarRpcPort } from './avatar-rpc-port'
import type { AvatarStores } from './avatar-stores'
import {
  avatarMutationTargets,
  avatarTargetEnded,
  endsAvatarTarget
} from './avatar-target-lifecycle'

export type AvatarUserActionsDeps = {
  stores: Pick<AvatarStores, 'log' | 'targets'>
  rpc: Pick<AvatarRpcPort, 'call'>
  /** The avatar's running turn, or null between turns. */
  currentTurnId(): string | null
  /** Sends entries into the running turn at once; false when they must wait for the next wake. */
  steer(entries: AvatarLogEntry[]): Promise<boolean>
  /** Queues entries for the next wake. */
  queue(entry: AvatarLogEntry): void
  warn?: (message: string, fields: Record<string, unknown>) => void
}

/**
 * Your actions on targets the avatar started or steered. Each successful mutation of yours on an
 * active target is logged as `user-acted` and rides the avatar's next wake, or goes into its
 * running turn at once when it touched that same target in this turn. A mutation that ends the
 * target also ends its row.
 */
export class AvatarUserActions {
  private readonly touchedInTurn = new Map<string, string>()
  private readonly stopTouchWatch: () => void

  constructor(private readonly deps: AvatarUserActionsDeps) {
    this.stopTouchWatch = deps.stores.targets.onTouch((record) => {
      const turnId = deps.currentTurnId()
      if (turnId === null) {
        this.touchedInTurn.delete(record.targetKey)
      } else {
        this.touchedInTurn.set(record.targetKey, turnId)
      }
    })
  }

  /** A mutation of yours that succeeded on the named execution host. */
  async observe(
    method: string,
    params: unknown,
    hostId: string = AVATAR_LOCAL_HOST_ID
  ): Promise<void> {
    const { stores, rpc } = this.deps
    const endsTarget = endsAvatarTarget(method, params)
    for (const target of avatarMutationTargets(method, params, hostId)) {
      const active = stores.targets.findActive(target)
      if (active === null) {
        continue
      }
      if (!endsTarget && (await avatarTargetEnded(rpc, target))) {
        stores.targets.deactivate(target)
        continue
      }
      const entry = stores.log.append({
        kind: 'user-acted',
        target: active.target,
        body: { method }
      })
      if (endsTarget) {
        stores.targets.deactivate(target)
      }
      void this.deliver(entry, active.targetKey)
    }
  }

  dispose(): void {
    this.stopTouchWatch()
    this.touchedInTurn.clear()
  }

  private async deliver(entry: AvatarLogEntry, targetKey: string): Promise<void> {
    const turnId = this.deps.currentTurnId()
    if (turnId !== null && this.touchedInTurn.get(targetKey) === turnId) {
      try {
        if (await this.deps.steer([entry])) {
          return
        }
      } catch (error) {
        this.warn('your action could not reach the running turn', { error: String(error) })
      }
    }
    this.deps.queue(entry)
  }

  private warn(message: string, fields: Record<string, unknown>): void {
    if (this.deps.warn) {
      this.deps.warn(message, fields)
    } else {
      console.warn(`[avatar] ${message}`, fields)
    }
  }
}

const observers = new WeakMap<object, AvatarUserActions>()

/** Routes this runtime's successful user mutations to `actions`; null unbinds. */
export function bindAvatarUserActions(runtime: object, actions: AvatarUserActions | null): void {
  if (actions === null) {
    observers.delete(runtime)
  } else {
    observers.set(runtime, actions)
  }
}

/**
 * The dispatcher's hook after a call succeeds. A no-op unless the avatar runs on this runtime
 * and the caller is you (the desktop UI or your paired phone).
 */
export function noteAvatarUserMutation(
  runtime: object,
  method: string,
  params: unknown,
  context: Pick<RpcContext, 'caller' | 'clientKind'>,
  hostId?: string
): void {
  const actions = observers.get(runtime)
  if (actions === undefined || !hasUserTransportProvenance(context.caller, context.clientKind)) {
    return
  }
  void actions.observe(method, params, hostId).catch((error: unknown) => {
    console.warn('[avatar] your action could not be recorded for the avatar', {
      method,
      error: String(error)
    })
  })
}
