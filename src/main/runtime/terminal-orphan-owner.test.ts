import { describe, expect, it } from 'vitest'
import { terminalOrphanExecutionOwnersEqual } from './terminal-orphan-owner'

describe('terminal orphan execution owner', () => {
  it('requires exact SSH host ownership', () => {
    expect(
      terminalOrphanExecutionOwnersEqual({ connectionId: 'ssh-a' }, { connectionId: 'ssh-b' })
    ).toBe(false)
    expect(
      terminalOrphanExecutionOwnersEqual({ connectionId: 'ssh-a' }, { connectionId: 'ssh-a' })
    ).toBe(true)
  })

  it('matches two local owners', () => {
    expect(terminalOrphanExecutionOwnersEqual({ connectionId: null }, { connectionId: null })).toBe(
      true
    )
    expect(
      terminalOrphanExecutionOwnersEqual({ connectionId: null }, { connectionId: 'ssh-a' })
    ).toBe(false)
  })
})
