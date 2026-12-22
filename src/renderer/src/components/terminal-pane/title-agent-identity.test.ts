import { describe, expect, it } from 'vitest'
import { titleHasExplicitAgentIdentity } from './title-agent-identity'

describe('titleHasExplicitAgentIdentity', () => {
  it('recognizes Devin titles through the shared token matcher', () => {
    expect(titleHasExplicitAgentIdentity('devin ready')).toBe(true)
    expect(titleHasExplicitAgentIdentity('Devin working')).toBe(true)
  })

  it('rejects Devin path and compound fragments', () => {
    expect(titleHasExplicitAgentIdentity('/work/devin/ready')).toBe(false)
    expect(titleHasExplicitAgentIdentity('devin-fixtures ready')).toBe(false)
  })
})
