import type { AgentUsageSample } from '@quirky/plugin-sdk'
import { usageSessionId } from '@quirky/plugin-sdk/agent-usage'
import { expect, it } from 'vitest'
import { consultationCost } from './pilot-report'

const PROJECT = 'project:notes'

it('adds up what waking an owner cost when the agent started its count again', async () => {
  const session = async ({ sessionId }: { sessionId: string }) => {
    const samples = ['400', '900', '250'].map((micros, index): AgentUsageSample => ({
      sampleId: `sample-${index}`,
      cursor: `sample-${index}`,
      sessionId,
      projectKey: PROJECT,
      workspaceId: null,
      agent: 'claude',
      model: null,
      revision: 1,
      capturedAt: index,
      micros,
      currency: 'USD',
      quality: 'estimated'
    }))
    return sessionId === usageSessionId(PROJECT, 'owner-1')
      ? { sessionId, samples, coverage: 'complete' as const }
      : { sessionId, samples: [], coverage: 'unavailable' as const }
  }

  expect(await consultationCost({ session }, PROJECT, [{ ownerSessionId: 'owner-1' }])).toEqual({
    totals: [{ currency: 'USD', micros: '1150' }],
    quality: 'estimated'
  })
})
