import { afterEach, expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../shared/agent-session-record.test-fixture'
import type { AgentSessionCost } from '../../shared/agent-session-context-usage'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { agentUsageOwner } from './plugin-agent-usage-owner'

afterEach(() => setStructuredAgentSessionHost(null))

it("tells a plugin which of a chat's costs are estimates", async () => {
  const record = agentSessionRecordFixture()
  record.location = {
    ...record.location,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    workspaceKind: 'folder',
    workspaceId: 'folder-1'
  }
  const costs: AgentSessionCost[] = [
    { usd: 0.25, capturedAt: 1, quality: 'estimated' },
    { usd: 0.5, capturedAt: 2 }
  ]
  const items = costs.map((sessionCost, index) => ({
    itemId: `turn-${index}`,
    revision: 1,
    sequence: index,
    observedAt: index,
    body: {
      kind: 'turn',
      turnId: `turn-${index}`,
      state: 'completed',
      contextUsage: { sessionCost }
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the usage owner reads only these parts of the host.
  setStructuredAgentSessionHost({
    journalSnapshot: async () => ({ items }),
    deps: { store: { listRecords: () => [record] } }
  } as never)

  const samples = await agentUsageOwner({ listProjects: () => [] }).listProjectSamples(
    'folder:folder-1'
  )
  expect(samples.map(({ micros, quality }) => ({ micros, quality }))).toEqual([
    { micros: '250000', quality: 'estimated' },
    { micros: '500000', quality: 'reported' }
  ])
})
