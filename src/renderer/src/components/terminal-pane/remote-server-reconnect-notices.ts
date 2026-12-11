import { useCallback, useState, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import {
  CalmReconnectClock,
  type CalmReconnectMode,
  type CalmReconnectNotice
} from '../../../../shared/calm-reconnect-notice'
import { runtimeHostContactForEntry } from '../../../../shared/runtime-host-contact'
import type { RuntimeEnvironmentStatus } from '../../../../shared/runtime-host-status'

type ServerConnection = 'down' | 'negotiating' | 'online' | 'unknown'
type ServerNotice = { clock: CalmReconnectNotice; speaker: symbol | null; online: boolean }
type Surface = { visible: boolean; actionNeeded: boolean; listener: () => void }

export function terminalServerConnection(entry?: RuntimeEnvironmentStatus): ServerConnection {
  const contact = runtimeHostContactForEntry(entry)
  if (contact.verdict === 'unverifiable') {
    if (contact.reason === 'transport-down') {
      return 'down'
    }
    if (contact.reason === 'transport-connecting') {
      return 'negotiating'
    }
    return entry?.snapshot?.transport === 'ready' ? 'online' : 'unknown'
  }
  return contact.verdict === 'live' ? 'online' : 'unknown'
}

export class RemoteServerReconnectNotices {
  private readonly clock = new CalmReconnectClock()
  private clockMode: CalmReconnectMode = 'healthy'
  private readonly surfaces = new Map<symbol, Surface>()
  private connection: ServerConnection = 'unknown'
  private readonly stopClock: () => void
  private snapshot: ServerNotice | null = null
  private disposed = false

  constructor(private readonly disposeIfIdle: () => void) {
    this.stopClock = this.clock.subscribe(() => this.publish())
  }

  getSnapshot(): ServerNotice | null {
    return this.snapshot
  }

  setConnection(connection: ServerConnection): void {
    if (connection !== this.connection) {
      this.connection = connection
      this.updateClock()
      this.publish()
    }
  }

  observe(id: symbol, visible: boolean, actionNeeded: boolean, listener: () => void): () => void {
    const surface = { visible, actionNeeded, listener }
    this.surfaces.set(id, surface)
    this.updateClock()
    this.publish()
    return () => {
      if (this.surfaces.get(id) === surface) {
        this.surfaces.delete(id)
        this.publish()
      }
    }
  }

  private updateClock(): void {
    const down =
      this.connection === 'down' ||
      (this.connection === 'negotiating' && this.clock.getSnapshot()?.healthyAt === null)
    let mode: CalmReconnectMode = down ? 'recovering' : 'healthy'
    if (down) {
      for (const surface of this.surfaces.values()) {
        if (surface.visible && surface.actionNeeded) {
          mode = 'action'
          break
        }
      }
    }
    if (mode !== this.clockMode) {
      this.clockMode = mode
      this.clock.setMode(mode)
    }
  }

  private publish(): void {
    const clock = this.clock.getSnapshot()
    const previous = this.snapshot
    let speaker = previous?.speaker ?? null
    let candidate = speaker === null ? undefined : this.surfaces.get(speaker)
    if (!candidate?.visible) {
      speaker = null
      candidate = undefined
    }
    if (clock && !candidate?.actionNeeded) {
      for (const [id, surface] of this.surfaces) {
        if (!surface.visible) {
          continue
        }
        if (surface.actionNeeded) {
          speaker = id
          break
        }
        speaker ??= id
      }
    }
    const online = this.connection === 'online'
    if (
      clock
        ? previous?.clock !== clock || previous.speaker !== speaker || previous.online !== online
        : previous !== null
    ) {
      this.snapshot = clock ? { clock, speaker, online } : null
      this.surfaces.forEach((surface) => surface.listener())
    }
    if (clock === null && this.surfaces.size === 0 && !this.disposed) {
      this.disposed = true
      this.stopClock()
      this.disposeIfIdle()
    }
  }
}

const noticesByServer = new Map<string, RemoteServerReconnectNotices>()
function register(
  environmentId: string,
  surface: symbol,
  visible: boolean,
  actionNeeded: boolean,
  listener: () => void
) {
  const notices = noticesByServer.get(environmentId)
  if (notices) {
    return notices.observe(surface, visible, actionNeeded, listener)
  }
  const current = new RemoteServerReconnectNotices(() => {
    stopHostStatus()
    noticesByServer.delete(environmentId)
  })
  noticesByServer.set(environmentId, current)
  const unobserve = current.observe(surface, visible, actionNeeded, listener)
  const update = (state: ReturnType<typeof useAppStore.getState>) =>
    current.setConnection(
      terminalServerConnection(state.runtimeStatusByEnvironmentId.get(environmentId))
    )
  const stopHostStatus = useAppStore.subscribe(update)
  update(useAppStore.getState())
  return unobserve
}

export function useServerReconnectNotice(
  environmentId: string | null,
  visible: boolean,
  actionNeeded: boolean
) {
  const [surface] = useState(() => Symbol())
  const subscribe = useCallback(
    (listener: () => void) =>
      environmentId === null
        ? () => {}
        : register(environmentId, surface, visible, actionNeeded, listener),
    [actionNeeded, environmentId, surface, visible]
  )
  const get = () =>
    environmentId === null ? null : (noticesByServer.get(environmentId)?.getSnapshot() ?? null)
  const notice = useSyncExternalStore(subscribe, get, () => null)
  const revealed = notice?.clock.shownAt != null
  return {
    quiet: revealed || notice?.clock.healthyAt === null,
    ownNotice:
      revealed && notice?.speaker === surface && (notice.clock.healthyAt === null || notice.online)
        ? notice.clock
        : null
  }
}
