import { describe, expect, it, vi } from 'vitest'
import type { TerminalLimitStatus } from '../../shared/terminal-limit-policy'
import { TerminalLimitWarning } from './terminal-limit-warning'

vi.mock('electron', () => ({ app: { once: vi.fn() } }))

// round 24: the test copy held 145 of the 256, the owner's Quirky about 111, and starts were refused
const ROUND_24_HERE = 145
const ROUND_24_ELSEWHERE = 111

function status(terminalsInUse?: number | null): TerminalLimitStatus {
  return {
    maxTerminals: 256,
    systemPtyLimit: 511,
    source: 'default',
    savedUnreadable: false,
    editable: true,
    daemonNonce: 'nonce',
    ...(terminalsInUse === undefined ? {} : { terminalsInUse })
  }
}

describe('TerminalLimitWarning', () => {
  it('warns once when every Quirky together nears the limit, not again on the next check', async () => {
    const notify = vi.fn(async () => true)
    const warning = new TerminalLimitWarning(notify)
    await warning.check(status(ROUND_24_HERE + ROUND_24_ELSEWHERE))
    await warning.check(status(ROUND_24_HERE + ROUND_24_ELSEWHERE))
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith({
      title: 'Quirky is close to its terminal limit',
      body:
        '256 terminals is the most this Mac can run, and 256 are open across every Quirky on it. ' +
        'Ask the avatar to clean up merged worktrees to free some.'
    })
  })

  it('stays quiet at 145 when no other Quirky holds terminals', async () => {
    const notify = vi.fn(async () => true)
    await new TerminalLimitWarning(notify).check(status(ROUND_24_HERE))
    expect(notify).not.toHaveBeenCalled()
  })

  it('stays quiet when an older daemon sends no shared count', async () => {
    const notify = vi.fn(async () => true)
    const warning = new TerminalLimitWarning(notify)
    await warning.check(status())
    await warning.check(status(null))
    await warning.check(null)
    expect(notify).not.toHaveBeenCalled()
  })

  it('warns again after the count drops clearly below and rises back', async () => {
    const notify = vi.fn(async () => true)
    const warning = new TerminalLimitWarning(notify)
    await warning.check(status(240))
    await warning.check(status(220))
    await warning.check(status(240))
    expect(notify).toHaveBeenCalledTimes(1)
    await warning.check(status(150))
    await warning.check(status(240))
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('tries again when nothing could show the notice yet', async () => {
    const notify = vi.fn(async () => false)
    const warning = new TerminalLimitWarning(notify)
    await warning.check(status(240))
    await warning.check(status(240))
    expect(notify).toHaveBeenCalledTimes(2)
  })
})
