import { expect, it, vi } from 'vitest'
import type { AgentProviderSessionMetadata } from '../../../shared/agent-session-resume'
import { QuirkyRuntimeService } from '../quirky-runtime'
import { waitForWorkerAgentReady } from '../launched-agent-composer-readiness'
import { OrchestrationDb } from './db'
import { sendAgentTurn } from './send-agent-turn'
import { resumeProvenLostWorker } from './worker-restart-recovery'

vi.mock('../launched-agent-composer-readiness', () => ({ waitForWorkerAgentReady: vi.fn() }))
vi.mock('./send-agent-turn', () => ({ sendAgentTurn: vi.fn() }))

it.each(['different-session', 'different-history-file', 'same-history'] as const)(
  'does not rebind or write an old mailbox unless the resumed provider proves %s',
  async (scenario) => {
    const db = new OrchestrationDb(':memory:')
    const runtime = new QuirkyRuntimeService()
    runtime.setOrchestrationDb(db)
    const ready = vi.mocked(waitForWorkerAgentReady)
    const deliver = vi.mocked(sendAgentTurn)
    ready.mockClear()
    deliver.mockClear()
    ready.mockResolvedValue({
      satisfied: true,
      status: 'running',
      handle: 'term_resumed',
      condition: 'tui-idle',
      exitCode: null
    })
    const close = vi.spyOn(runtime, 'closeTerminal').mockResolvedValue({
      handle: 'term_resumed',
      tabId: 'resumed',
      ptyKilled: true
    })
    try {
      const run = db.createRun({
        objective: 'preserve worker history',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: null
      })
      const { dispatch, task } = db.createStartingWorkerDispatch({
        taskId: db.createTask({ runId: run.id, spec: 'worker assignment' }).id,
        startOptions: { agent: 'codex' },
        creator: { kind: 'system' },
        maxDepth: 1
      })
      const old = {
        paneKey: 'old:5930de85-218b-41ae-ab2e-4ee51ba58a6d',
        handle: 'term_original',
        processIncarnation: 'pty-original:incarnation-1',
        worktreeId: 'folder-workspace'
      }
      const resumed = {
        runtimeId: runtime.getRuntimeId(),
        terminalHandle: 'term_resumed',
        ptyId: 'pty-resumed',
        paneKey: 'resumed:5930de85-218b-41ae-ab2e-4ee51ba58a6d',
        processIncarnation: 'pty-resumed:incarnation-2',
        worktreeId: old.worktreeId,
        launchTokenHash: 'recorded-resume-launch',
        hostScope: { kind: 'local', hostId: 'local' } as const
      }
      db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        ...old,
        effects: [],
        setupState: 'not_configured',
        terminalOwnership: 'created'
      })
      db.markWorkerDispatchReady(dispatch.id)
      const original: AgentProviderSessionMetadata = {
        key: 'session_id',
        id: 'provider-original',
        transcriptPath: '/fixture/history.jsonl'
      }
      vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockReturnValue(resumed)
      vi.spyOn(runtime, 'getExactWorkerProviderSession').mockReturnValue({
        agent: 'codex',
        connectionId: null,
        paneKey: resumed.paneKey,
        processIncarnation: resumed.processIncarnation,
        observedAt: Date.now(),
        providerSession: {
          ...original,
          ...(scenario === 'different-session' ? { id: 'provider-other' } : {}),
          ...(scenario === 'different-history-file'
            ? { transcriptPath: '/fixture/other/history.jsonl' }
            : {})
        }
      })
      const result = await resumeProvenLostWorker(
        runtime,
        {
          dispatchId: dispatch.id,
          dispatchStatus: 'dispatched',
          contractVersion: dispatch.contract_version,
          taskId: task.id,
          worktreeId: old.worktreeId,
          terminalHandle: old.handle,
          paneKey: old.paneKey,
          tabId: 'old',
          leafId: '5930de85-218b-41ae-ab2e-4ee51ba58a6d',
          processIncarnation: old.processIncarnation,
          ptyId: 'pty-original',
          incarnationId: 'incarnation-1'
        },
        { agent: 'codex', session: original, connectionId: null },
        async () => ({ handle: resumed.terminalHandle })
      )
      const matches = scenario === 'same-history'
      expect(result).toBe(matches)
      expect(db.getDispatchContextById(dispatch.id)?.process_incarnation).toBe(
        matches ? resumed.processIncarnation : old.processIncarnation
      )
      expect(deliver).toHaveBeenCalledTimes(matches ? 1 : 0)
      expect(close).toHaveBeenCalledTimes(matches ? 0 : 1)
    } finally {
      runtime.stopOrchestrationDbMaintenance()
      db.close()
    }
  }
)
