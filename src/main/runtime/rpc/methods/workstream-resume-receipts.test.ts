import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS,
  parseAgentSessionOperationTimestamp
} from '../../../../shared/agent-session-host-authority'
import { codexProviderHandle } from '../../../../shared/agent-session-provider-handle-encoding'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session-record'
import { createStructuredAgentSessionOperationId } from '../../../../shared/structured-agent-session-mutation'
import type { WorkspaceKey } from '../../../../shared/folder-workspace-types'
import { resumeHostChat } from '../../../agent-launch/host-chat-launch'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { structuredAgentSessionsHeld } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { readPersistedTestAgentSessionStore } from '../../agent-session-record-store-test-harness'
import { commitStructuredAgentSessionCreate } from './structured-agent-session-create'
import {
  SOURCE_TAB,
  caller,
  directory,
  host,
  runtime,
  store
} from './structured-chat-tab-table.test-fixture'

const homes: { workspaceKey: WorkspaceKey; location: AgentSessionExecutionLocation }[] = [
  { workspaceKey: 'worktree:workspace-1', location: HOST_TEST_LOCATION },
  {
    workspaceKey: 'folder:workstream-home',
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: 'folder:workstream-home',
      workspaceKind: 'folder'
    }
  }
]

it.each(homes)(
  'resumes one owned chat in $workspaceKey and replays only its exact create receipt',
  async ({ workspaceKey, location }) => {
    const worktree = `id:${location.workspaceId}`
    const path = join(directory, 'rollout.jsonl')
    const text = 'Last message from the previous conversation'
    await writeFile(
      path,
      [
        {
          type: 'session_meta',
          payload: {
            id: HOST_TEST_THREAD,
            timestamp: new Date(HOST_TEST_NOW).toISOString(),
            cwd: directory
          }
        },
        { type: 'response_item', payload: { type: 'message', role: 'user', content: text } }
      ]
        .map((line) => JSON.stringify(line))
        .join('\n')
    )
    vi.spyOn(Date, 'now').mockReturnValue(HOST_TEST_NOW)
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
    // Supply the workspace and transcript a host would resolve; leave the envelope and ledger real.
    vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
      async (intent) => {
        if (
          intent.worktree !== worktree ||
          intent.resumeFrom?.providerSessionId !== HOST_TEST_THREAD
        ) {
          throw new Error('Unexpected Workstreams home or provider conversation')
        }
        return hostTestAttachParams(null, {
          envelope: { ...intent.envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
          location,
          accountHome: { variable: 'CODEX_HOME', path: directory },
          providerHandle: undefined,
          adopt: { providerHandle: codexProviderHandle(HOST_TEST_THREAD), transcriptPath: path }
        })
      }
    )
    host.deps.probeOwner = async () => ({ outcome: 'identity-matched', matchedOn: ['spawn-token'] })
    const attach = vi.spyOn(host, 'attach')
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const acquired = vi
      .spyOn(host.deps.adapter, 'acquire')
      .mockImplementationOnce(async (input) => {
        entered.resolve()
        await release.promise
        return {
          acquisitionGeneration: 'inert-resume',
          process: {
            hostId: location.executionHostId,
            processStartTimeMs: HOST_TEST_NOW,
            pid: 4001,
            spawnToken: input.spawnToken
          }
        }
      })
    const before = await runtime.listMobileSessionTabs(worktree)
    const launch = resumeHostChat(runtime, {
      agent: 'codex',
      workspaceKey,
      sessionId: HOST_TEST_SESSION,
      providerSessionId: HOST_TEST_THREAD,
      model: null
    })

    const pending = await (async () => {
      try {
        await Promise.race([entered.promise, launch])
        const [, params] = attach.mock.calls[0]!
        const operationId = params.envelope.clientOperationId
        expect(parseAgentSessionOperationTimestamp(operationId)).toBe(HOST_TEST_NOW)
        expect(store.listOperationRows()).toEqual([
          expect.objectContaining({
            operationId,
            callerKey: caller.callerKey,
            outcome: { status: 'pending' }
          })
        ])
        expect(store.getSessionTabId(HOST_TEST_SESSION)).toBeNull()
        const existing = {
          runtime,
          caller,
          activate: false,
          prepared: {
            host,
            attachParams: params,
            tab: { workspaceId: location.workspaceId, agent: params.agent }
          }
        }
        const replay = commitStructuredAgentSessionCreate(existing)
        const wrongCaller = host.attach({ callerKey: 'trusted-local:other' }, params)
        const fromOldHost = host.attach(
          caller,
          hostTestAttachParams(null, {
            ...params,
            location: { ...location, executionHostId: 'previous-host' }
          })
        )
        const stale = host.attach(caller, {
          ...params,
          envelope: {
            ...params.envelope,
            clientOperationId: createStructuredAgentSessionOperationId(
              randomUUID,
              HOST_TEST_NOW - AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS - 1
            )
          }
        })
        const bareUuid = host.attach(caller, {
          ...params,
          envelope: { ...params.envelope, clientOperationId: randomUUID() }
        })
        return { operationId, replay, wrongCaller, fromOldHost, stale, bareUuid }
      } finally {
        release.resolve()
        await launch
      }
    })()

    expect(await pending.replay).toMatchObject({
      ok: true,
      replayed: true,
      value: { sessionId: HOST_TEST_SESSION, tabId: SOURCE_TAB }
    })
    expect(await pending.wrongCaller).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_conflict', details: { reason: 'sessionExists' } }
    })
    expect(await pending.fromOldHost).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_conflict',
        details: { reason: 'operationIdReused' }
      }
    })
    expect(await pending.stale).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_expired', details: { reason: 'operationExpired' } }
    })
    expect(await pending.bareUuid).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'operationIdInvalid' }
      }
    })
    expect(acquired).toHaveBeenCalledOnce()
    expect(store.listRecords()).toMatchObject([
      {
        sessionId: HOST_TEST_SESSION,
        location,
        providerHandleChain: [{ origin: 'adopted', handle: { nativeId: HOST_TEST_THREAD } }],
        lease: { claimStatus: 'live', runtimeFence: 1, ownerProcess: { pid: 4001 } }
      }
    ])
    expect(structuredAgentSessionsHeld()).toBe(true)
    expect(host.listSessionTabs()).toEqual([
      { sessionId: HOST_TEST_SESSION, workspaceId: location.workspaceId, agent: 'codex' }
    ])
    const persisted = await readPersistedTestAgentSessionStore(directory)
    expect(Object.values(persisted.operations)).toMatchObject([
      {
        callerKey: caller.callerKey,
        operationId: pending.operationId,
        outcome: { status: 'succeeded', sessionId: HOST_TEST_SESSION }
      }
    ])
    expect(persisted.sessionTabs).toEqual([{ sessionId: HOST_TEST_SESSION, tabId: SOURCE_TAB }])
    expect(await runtime.listMobileSessionTabs(worktree)).toMatchObject({
      activeTabId: before.activeTabId,
      tabs: [
        { type: 'agent-session', sessionId: HOST_TEST_SESSION, agent: 'codex', isActive: false }
      ]
    })
    const journal = await host.journalSnapshot(HOST_TEST_SESSION)
    expect(journal.items.filter(({ body }) => body.kind === 'message')).toMatchObject([
      { body: { role: 'user', blocks: [{ type: 'text', text }] } }
    ])
  }
)
