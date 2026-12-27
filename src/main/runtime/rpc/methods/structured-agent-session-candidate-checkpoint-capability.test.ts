import '../unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../../ipc/desktop-renderer-runtime-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../../shared/remote-runtime-client-capabilities'
import { WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY } from '../../../../shared/workspace-unread-raise-capability'
import { parseRuntimeClientCapabilities } from '../runtime-client-capabilities'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../../shared/agent-session-runtime-capabilities'
import {
  call,
  clearStructuredHostStub,
  installStructuredHostStub,
  SESSION,
  STRUCTURED_CLIENT
} from './structured-agent-session-rpc.test-fixture'

const DESKTOP_CLIENT = {
  clientKind: 'runtime' as const,
  clientCapabilities: [...DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES]
}
// Export negotiates on the checkpoint capability (its support is host-advertised), and the
// transport derives exactly this pair per checkpoint request: the structured family the
// surface gate needs plus the checkpoint capability its own guard needs. No export client cap.
const CHECKPOINT_ONLY_CLIENT = {
  clientKind: 'runtime' as const,
  clientCapabilities: [
    STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
    AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
  ]
}
const UNSUPPORTED = { message: expect.stringContaining('structured_agent_session_unsupported') }
const LIST_PARAMS = { sessionId: SESSION, objectiveRevision: 'rev-1' }
const EXPORT_PARAMS = { sessionId: SESSION, objectiveRevision: 'rev-1', candidate: 1 }

beforeEach(installStructuredHostStub)
afterEach(clearStructuredHostStub)

describe('candidate checkpoint client capability', () => {
  it('keeps the released paired identity surface inside the legacy parser maximum', () => {
    // Checkpoint/export caps ride per-request (see the renderer candidate client), never the
    // identity list: an older parser drops an oversized list whole, taking every previous
    // feature with it, so the released surface stays exactly as it was.
    expect(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES).not.toContain(
      AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
    )
    expect(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES).not.toContain(
      AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY
    )
    expect(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES).not.toContain(
      AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY
    )
    const declared = remoteRuntimeClientCapabilities([
      ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY
    ])
    expect(parseRuntimeClientCapabilities(declared)).toEqual(declared)
  })

  it('the desktop renderer list reaches checkpoints and disposable export on its own host', async () => {
    expect(
      await call('agentSession.candidateCheckpoints', LIST_PARAMS, DESKTOP_CLIENT)
    ).toMatchObject({ ok: true, result: { candidates: [] } })
    expect(
      await call('agentSession.candidateCheckpointExport', EXPORT_PARAMS, DESKTOP_CLIENT)
    ).toMatchObject({ ok: true, result: { ok: false, reason: 'unavailable' } })
    expect(
      await call('agentSession.candidateCheckpointExports', LIST_PARAMS, DESKTOP_CLIENT)
    ).toMatchObject({ ok: true, result: { exports: [] } })
    expect(
      await call(
        'agentSession.candidateCheckpointObjective',
        { sessionId: SESSION },
        DESKTOP_CLIENT
      )
    ).toMatchObject({ ok: true, result: { current: { revision: 'pi-objective-v1' } } })
    expect(
      await call(
        'agentSession.candidateCheckpointObjectiveSet',
        { sessionId: SESSION, expectedCurrent: null },
        DESKTOP_CLIENT
      )
    ).toMatchObject({ ok: true, result: { ok: true, objective: { revision: 'host-obj-1' } } })
  })

  it('a checkpoint-only client reaches disposable export without an export client capability', async () => {
    expect(DESKTOP_CLIENT.clientCapabilities).not.toContain(
      AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY
    )
    expect(
      await call('agentSession.candidateCheckpointExport', EXPORT_PARAMS, CHECKPOINT_ONLY_CLIENT)
    ).toMatchObject({ ok: true, result: { ok: false, reason: 'unavailable' } })
    expect(
      await call('agentSession.candidateCheckpointExports', LIST_PARAMS, CHECKPOINT_ONLY_CLIENT)
    ).toMatchObject({ ok: true, result: { exports: [] } })
    expect(
      await call(
        'agentSession.candidateCheckpointExportCleanup',
        { sessionId: SESSION, exportId: 'export-1' },
        CHECKPOINT_ONLY_CLIENT
      )
    ).toMatchObject({ ok: true, result: { ok: true } })
    expect(
      await call(
        'agentSession.candidateCheckpointObjectiveSet',
        { sessionId: SESSION, expectedCurrent: null },
        CHECKPOINT_ONLY_CLIENT
      )
    ).toMatchObject({ ok: true, result: { ok: true } })
  })

  it('a runtime client without the capabilities is refused before the host is asked', async () => {
    expect(
      await call('agentSession.candidateCheckpoints', LIST_PARAMS, STRUCTURED_CLIENT)
    ).toMatchObject({ ok: false, error: UNSUPPORTED })
    expect(
      await call('agentSession.candidateCheckpointExport', EXPORT_PARAMS, STRUCTURED_CLIENT)
    ).toMatchObject({ ok: false, error: UNSUPPORTED })
    expect(
      await call('agentSession.candidateCheckpointExports', LIST_PARAMS, STRUCTURED_CLIENT)
    ).toMatchObject({ ok: false, error: UNSUPPORTED })
    expect(
      await call(
        'agentSession.candidateCheckpointObjective',
        { sessionId: SESSION },
        STRUCTURED_CLIENT
      )
    ).toMatchObject({ ok: false, error: UNSUPPORTED })
    expect(
      await call(
        'agentSession.candidateCheckpointObjectiveSet',
        { sessionId: SESSION, expectedCurrent: null },
        STRUCTURED_CLIENT
      )
    ).toMatchObject({ ok: false, error: UNSUPPORTED })
  })
})
