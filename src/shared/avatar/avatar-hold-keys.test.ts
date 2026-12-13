import { describe, expect, it } from 'vitest'
import { holdKeyOf, parseHoldKey, type ParsedHoldKey } from './avatar-hold-keys'

describe('issue workflow hold keys', () => {
  const keys: { key: ParsedHoldKey; text: string }[] = [
    {
      key: {
        kind: 'issue-workflow',
        hostId: 'local',
        subject: { type: 'offer', offerId: 'wfo_1' }
      },
      text: 'iwf:local:offer:wfo_1'
    },
    {
      key: {
        kind: 'issue-workflow',
        hostId: 'runtime:env-1',
        subject: { type: 'revision', workflowUid: 'wf_9', rev: 5, contentHash: 'ab12cd' }
      },
      text: 'iwf:runtime:env-1:rev:wf_9:5:ab12cd'
    },
    {
      key: {
        kind: 'issue-workflow',
        hostId: 'local',
        subject: { type: 'attention', runId: 'wfr_3', stepId: 'fix-it' }
      },
      text: 'iwf:local:attention:wfr_3:fix-it'
    }
  ]

  it.each(keys)('formats and parses $text', ({ key, text }) => {
    expect(holdKeyOf(key)).toBe(text)
    expect(parseHoldKey(text)).toEqual(key)
  })

  it('keeps a host id that contains colons apart from the subject', () => {
    const parsed = parseHoldKey('iwf:runtime:env:2:offer:wfo_7')
    expect(parsed).toEqual({
      kind: 'issue-workflow',
      hostId: 'runtime:env:2',
      subject: { type: 'offer', offerId: 'wfo_7' }
    })
  })

  it.each(['iwf:local', 'iwf:local:offer:', 'iwf:local:rev:wf_1:five:abc', 'iwf:local:other:x'])(
    'reads %s as no known key',
    (text) => {
      expect(parseHoldKey(text)).toBeNull()
    }
  )

  it('names a different subject for a different revision text', () => {
    const a = holdKeyOf({
      kind: 'issue-workflow',
      hostId: 'local',
      subject: { type: 'revision', workflowUid: 'wf_1', rev: 2, contentHash: 'aaa' }
    })
    const b = holdKeyOf({
      kind: 'issue-workflow',
      hostId: 'local',
      subject: { type: 'revision', workflowUid: 'wf_1', rev: 2, contentHash: 'bbb' }
    })
    expect(a).not.toBe(b)
  })

  it('still parses the keys it knew before', () => {
    expect(parseHoldKey('ask:local:ask_1')).toEqual({
      kind: 'ask',
      hostId: 'local',
      askId: 'ask_1'
    })
  })
})
