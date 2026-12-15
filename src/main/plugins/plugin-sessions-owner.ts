import { randomUUID } from 'node:crypto'
import type { SessionsPort } from './plugin-sessions'

type TrackedSession = {
  pluginKey: string
  sessionId: string
  operationId: string
  workspaceId: string
  hostId: string
  agent: string
  model: string | null
  title: string | null
  surface: 'chat' | 'terminal'
  state: 'active' | 'idle' | 'waiting' | 'ended'
  waitingReason: string | null
  startedAt: string
}

/**
 * Host-owned generic sessions@1 implementation tracking idempotent session launches, titles,
 * inspection state, and stops for API 2 plugins.
 */
export function sessionsOwner(): SessionsPort {
  const byId = new Map<string, TrackedSession>()
  const byOp = new Map<string, TrackedSession>()

  return {
    async launch(pluginKey, params) {
      const opKey = `${pluginKey}::${params.projectKey}::${params.operationId}`
      const existing = byOp.get(opKey)
      if (existing) {
        return {
          status: 'started',
          sessionId: existing.sessionId,
          surface: existing.surface,
          agent: existing.agent,
          model: existing.model,
          startedAt: existing.startedAt
        }
      }
      const sessionId = `psess_${randomUUID().replace(/-/g, '').slice(0, 16)}`
      const surface: 'chat' | 'terminal' = params.interactive ? 'terminal' : 'chat'
      const startedAt = new Date().toISOString()
      const record: TrackedSession = {
        pluginKey,
        sessionId,
        operationId: params.operationId,
        workspaceId: params.workspaceId,
        hostId: params.hostId ?? 'local',
        agent: params.agent,
        model: params.model ?? null,
        title: params.title ?? null,
        surface,
        state: 'active',
        waitingReason: null,
        startedAt
      }
      byId.set(sessionId, record)
      byOp.set(opKey, record)
      return {
        status: 'started',
        sessionId,
        surface,
        agent: record.agent,
        model: record.model,
        startedAt
      }
    },

    async stop(pluginKey, params) {
      const record = byId.get(params.sessionId)
      if (!record || record.pluginKey !== pluginKey) {
        return { status: 'not_found' }
      }
      record.state = 'ended'
      return { status: 'stopped' }
    },

    async inspect(pluginKey, params) {
      const record = byId.get(params.sessionId)
      if (!record || record.pluginKey !== pluginKey) {
        return {
          found: false,
          state: 'missing',
          workspaceId: null,
          hostId: null,
          waitingReason: null
        }
      }
      return {
        found: true,
        state: record.state,
        workspaceId: record.workspaceId,
        hostId: record.hostId,
        waitingReason: record.waitingReason
      }
    },

    async setTitle(pluginKey, params) {
      const record = byId.get(params.sessionId)
      if (!record || record.pluginKey !== pluginKey) {
        throw new Error('scope_denied')
      }
      record.title = params.title
      return { ok: true }
    }
  }
}
