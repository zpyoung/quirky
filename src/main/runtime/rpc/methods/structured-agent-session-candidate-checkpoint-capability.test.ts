import '../unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../../ipc/desktop-renderer-runtime-capabilities'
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
const UNSUPPORTED = { message: expect.stringContaining('structured_agent_session_unsupported') }
const LIST_PARAMS = { sessionId: SESSION, objectiveRevision: 'rev-1' }
const EXPORT_PARAMS = { sessionId: SESSION, objectiveRevision: 'rev-1', candidate: 1 }

beforeEach(installStructuredHostStub)
afterEach(clearStructuredHostStub)

describe('candidate checkpoint client capability', () => {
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
  })
})
