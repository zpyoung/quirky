import { describe, expect, it } from 'vitest'
import type { AgentSessionModelOption } from '../../shared/agent-session-wire'
import {
  assertAgentSessionOptionsAdmitted,
  consultPeerAdmissionModels
} from './agent-session-record-options'

// omp's saved listing: an effort menu only for the model its catalog session ran
const OMP_ROWS: AgentSessionModelOption[] = [
  {
    id: 'google/gemini-4-neon',
    label: 'Neon',
    isDefault: true,
    efforts: [{ value: 'low', label: 'Low' }]
  },
  { id: 'openai/gpt-6-luna', label: 'Luna', isDefault: false, efforts: [] }
]

describe('consultPeerAdmissionModels', () => {
  it('admits a peer effort on a model whose row lists no efforts', () => {
    const options = { model: 'openai/gpt-6-luna', effort: 'high' }
    expect(() => assertAgentSessionOptionsAdmitted('omp', OMP_ROWS, options)).toThrow(
      'agent_session_operation_invalid'
    )
    expect(() =>
      assertAgentSessionOptionsAdmitted('omp', consultPeerAdmissionModels(OMP_ROWS), options)
    ).not.toThrow()
  })

  it('still refuses an effort the row lists as not offered', () => {
    expect(() =>
      assertAgentSessionOptionsAdmitted('omp', consultPeerAdmissionModels(OMP_ROWS), {
        model: 'google/gemini-4-neon',
        effort: 'high'
      })
    ).toThrow('agent_session_operation_invalid')
  })
})
