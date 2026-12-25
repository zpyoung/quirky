import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { isStructuredAgentId } from '../../../shared/agent-session-provider-handle-encoding'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../shared/agent-session-journal-types'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { getProfileUserDataPath } from '../../quirky-profiles/profile-storage-paths'
import { discoverSkills } from '../../skills/discovery'
import { writePluginFileAtomically } from '../../plugins/plugin-atomic-file-write'
import { chatCatalog, currentChatRegistry } from '../../plugins/plugin-chat-registry'
import { resolveAgentSessionLaunchDirectory } from '../../runtime/agent-session-launch-directory'
import {
  sendAgentTurn,
  type StructuredAgentTurnHost
} from '../../runtime/orchestration/send-agent-turn'
import type { StructuredAgentSessionHostDeps } from '../agent-session-wire/structured-agent-session-host-types'
import type { StructuredAgentSessionTurnCompletionSubscriber } from '../agent-session-wire/structured-agent-session-turn-completion-feed'
import type { JournalItemAppendOptions } from '../agent-session-journal/journal-store-contracts'
import { readOnlyHoldOf } from '../read-only-session-gate'
import { nativeChatScratchFolderFor } from '../native-chat-scratch-folder'
import { ChatEngine, type ChatPorts } from './chat-engine'
import { ChatRecords, digest } from './chat-records'
import { workflowPathsOutside } from './workflow-codex-detection'

export const WORKFLOW_CALLER_KEY = 'quirky:workflow'
type Host = {
  deps: () => Pick<StructuredAgentSessionHostDeps, 'store' | 'resolveWorkspacePath' | 'logger'>
  turnHost: StructuredAgentTurnHost
  serialize: ChatPorts['serialize']
  journal: (session: string) => Promise<{
    visitItems(visit: (itemId: string, sequence: number, body: AgentJournalItemBody) => void): void
    appendItem(
      identity: { provider: 'quirky'; clientMessageId: string },
      body: AgentJournalItemBody,
      options: JournalItemAppendOptions
    ): Promise<unknown>
  }>
  setPermissionMode: (session: string, mode: string) => Promise<void>
  restartAgent: ChatPorts['restart']
}

export function scratch(session: string) {
  return nativeChatScratchFolderFor(getProfileUserDataPath(), session)
}
export async function workflowPreferences(
  plugin: string,
  workflow: string,
  source: string,
  values?: Record<string, string>
) {
  const dir = join(getProfileUserDataPath(), 'chat-workflows', 'settings')
  const path = join(dir, digest([plugin, workflow, source]))
  if (values) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writePluginFileAtomically(path, JSON.stringify(values), { mode: 0o600 })
    return values
  }
  try {
    return z.record(z.string(), z.string()).parse(JSON.parse(await readFile(path, 'utf8')))
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') {
      return {}
    }
    throw e
  }
}
export function createHostWorkflows(host: Host) {
  const records = new ChatRecords(getProfileUserDataPath)
  function session(id: string) {
    const record = host.deps().store.getRecord(id)
    if (!record || !isStructuredAgentId(record.provider) || readOnlyHoldOf(record)) {
      throw new Error('Unavailable session')
    }
    return { ...record, provider: record.provider }
  }
  async function directory(id: string) {
    const { store, resolveWorkspacePath } = host.deps()
    if (!resolveWorkspacePath) {
      throw new Error('Unavailable workspace')
    }
    return resolveAgentSessionLaunchDirectory({ store, resolveWorkspacePath }, session(id))
  }
  const engine = new ChatEngine(records, {
    registry: currentChatRegistry,
    serialize: host.serialize,
    async context(id) {
      const { location, lease, provider, permissionMode, options } = session(id)
      const { workspaceId } = location
      const workspace = location.workspaceKind === 'folder' ? 'folder' : 'git'
      const skills = chatCatalog().flatMap((route) => route.workflow.skills ?? [])
      const names = skills.map((skill) => skill.split(':').at(-1)!)
      const found = names.length
        ? await discoverSkills({
            cwd: await directory(id),
            names,
            sourceKinds: ['home', 'repo', 'plugin']
          })
        : null
      return {
        workspaceId,
        workspace,
        project: workspace === 'git' ? getRepoIdFromWorktreeId(workspaceId) : workspaceId,
        provider,
        fence: lease.runtimeFence,
        priorMode: permissionMode ?? options?.permissionMode ?? 'ask',
        skills:
          found?.skills.map((s) => (s.pluginName ? `${s.pluginName}:${s.name}` : s.name)) ?? []
      }
    },
    check(id, binding) {
      const { location, lease, provider } = session(id)
      if (
        location.workspaceId !== binding.workspaceId ||
        provider !== binding.provider ||
        binding.fence !== lease.runtimeFence
      ) {
        throw new Error('stale_session')
      }
    },
    async preferences(...args) {
      return {
        locale: Intl.DateTimeFormat().resolvedOptions().locale,
        values: await workflowPreferences(...args)
      }
    },
    async policy(record) {
      const current = session(record.sessionId)
      const mode = record.policy === 'finished' ? record.priorMode : 'ask'
      if (
        current.provider === 'claude' &&
        mode &&
        mode !== (current.permissionMode ?? current.options?.permissionMode)
      ) {
        await host.setPermissionMode(record.sessionId, mode)
      }
    },
    async publish(record) {
      const { sessionId, pluginKey, workflowId, id, revision, policy, view } = record
      const journal = await host.journal(sessionId)
      await journal.appendItem(
        { provider: 'quirky', clientMessageId: `workflow:${id}` },
        {
          kind: 'plugin-workflow',
          version: 1,
          sessionId,
          provider: session(sessionId).provider,
          pluginKey,
          workflowId,
          instanceId: id,
          revision,
          attention: policy === 'restricted' ? view.attention : undefined,
          payload: { policy }
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE, fence: record.fence }
      )
    },
    async turn(record, operationId, text) {
      const outcome = await sendAgentTurn({
        kind: 'structured-session',
        host: host.turnHost,
        sessionId: record.sessionId,
        callerKey: WORKFLOW_CALLER_KEY,
        admissionOnly: true,
        turn: {
          body: {
            kind: 'message',
            role: 'user',
            blocks: [
              { type: 'text', text: `<!-- quirky-workflow -->\n${record.view.title}\n${text}` }
            ]
          },
          operationId,
          expectedRuntimeFence: record.fence,
          delivery: 'queue'
        }
      })
      if (outcome.kind === 'refused') {
        throw new Error(outcome.refusal.code)
      }
    },
    restart: host.restartAgent
  })
  return {
    engine,
    readOnlyGate(id: string) {
      const restricted = records.restricted(id)
      const gate = (active: boolean) =>
        active
          ? {
              scratchDir: scratch(id),
              sessionFolder: join(getProfileUserDataPath(), 'chat-workflows')
            }
          : null
      return typeof restricted === 'boolean' ? gate(restricted) : restricted.then(gate)
    },
    async settle(sessionId: string, turnId: string, outcome: string) {
      const active = await engine.read(sessionId)
      if (!active || active.record.policy !== 'restricted') {
        return
      }
      const { record, route } = active
      const { provider, lease } = session(sessionId)
      let changed = false
      if (provider === 'codex') {
        const cwd = await directory(sessionId)
        const journal = await host.journal(sessionId)
        journal.visitItems((_id, _seq, body) => {
          if (body.kind === 'turn-changes' && body.turnId === turnId) {
            changed ||= workflowPathsOutside(body.files, cwd, [scratch(sessionId)]).length > 0
          }
        })
      }
      await engine.dispatch(
        {
          sessionId,
          pluginKey: record.pluginKey,
          workflowId: record.workflowId,
          generation: route.generation,
          operationId: `settle.${turnId}`,
          expectedRevision: record.revision,
          stepId: record.view.stepId,
          fence: lease.runtimeFence,
          event: { kind: 'settled', outcome: outcome === 'success' ? 'success' : 'failed', changed }
        },
        { actor: 'host', verify: () => {} }
      )
    }
  }
}

export function subscribeWorkflowTurnSettlements(
  feed: {
    subscribeTurnCompletions: (s: StructuredAgentSessionTurnCompletionSubscriber) => () => void
  },
  workflows: ReturnType<typeof createHostWorkflows>,
  logger: Pick<StructuredAgentSessionHostDeps['logger'], 'warn'>
) {
  feed.subscribeTurnCompletions({
    id: WORKFLOW_CALLER_KEY,
    emit(event) {
      if (event.type !== 'completion') {
        return
      }
      const { sessionId, turnId, outcome } = event.completion
      workflows
        .settle(sessionId, turnId, outcome)
        .catch((error: unknown) =>
          logger.warn('Unable to settle workflow', { scope: 'workflow', sessionId, error })
        )
    }
  })
}
