import { describe, expect, it } from 'vitest'
import { parseDebateCheckReply } from './consult-debate-check-reply'

describe('parseDebateCheckReply', () => {
  it.each(['CONFIRM', 'confirm.', '\n  Confirm  \nanything after'])('confirms on %j', (text) => {
    expect(parseDebateCheckReply(text)).toEqual({ kind: 'confirm' })
  })

  it('reads every DISPUTE line as one point', () => {
    const text = 'DISPUTE: the lock is released early\nnote\n  dispute:retry is unbounded  '
    expect(parseDebateCheckReply(text)).toEqual({
      kind: 'disputes',
      points: ['the lock is released early', 'retry is unbounded']
    })
  })

  it.each(['', 'I mostly agree.', 'CONFIRMED', 'DISPUTE:   '])('is unparsed for %j', (text) => {
    expect(parseDebateCheckReply(text)).toEqual({ kind: 'unparsed' })
  })
})
