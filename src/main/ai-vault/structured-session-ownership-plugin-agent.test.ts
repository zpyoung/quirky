import { afterEach, describe, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { structuredAgentRoster } from '../runtime/structured-agent-roster'
import { testPluginRegistration } from '../runtime/structured-agent-roster.test-support'
import {
  assertLegacyAiVaultResumeCommandAllowed,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions
} from './structured-session-ownership'
import { installOwnership, listResult } from './structured-session-ownership.test-support'

const AGENT = 'pi-bolt-p0123456789'
const ID = '019fd622-3c4d-7e5f-a061-7c8d9e0f1a2b'
const FILE = `/Users/me/.pi/agent/sessions/--repo--/2026-10-09T10-00-00-000Z_${ID}.jsonl`

const own = () =>
  installOwnership({
    handle: { transport: 'jsonl-rpc', agent: AGENT, nativeId: FILE },
    providerSessionId: ID
  })
const refused = (command: string) =>
  expect(assertLegacyAiVaultResumeCommandAllowed(command, async () => undefined)).rejects.toThrow(
    'agent_session_conflict'
  )

function piRow() {
  const result = listResult()
  result.sessions = [{ ...result.sessions[0]!, agent: 'pi', sessionId: ID, filePath: FILE }]
  return projectStructuredAiVaultSessions(result, OPENS_EVERY_STRUCTURED_CHAT).sessions[0]
}

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await structuredAgentRoster.remove(AGENT)
})

describe('a Pi session file a plugin agent’s chat owns', () => {
  it('refuses a terminal resume by either program, and opens the chat from Pi’s row', async () => {
    structuredAgentRoster.add(testPluginRegistration(AGENT))
    own()

    await refused(`pi --session ${ID}`)
    await refused(`pi-bolt --session ${ID}`)
    expect(piRow()?.structuredSession?.sessionId).toBe('session-alpha')
  })

  it('stays owned once the agent has left', async () => {
    structuredAgentRoster.add(testPluginRegistration(AGENT))
    await structuredAgentRoster.remove(AGENT)
    own()

    await refused(`pi --session ${ID}`)
    await refused(`pi-bolt --session ${ID}`)
    expect(piRow()?.structuredSession?.sessionId).toBe('session-alpha')
  })
})
