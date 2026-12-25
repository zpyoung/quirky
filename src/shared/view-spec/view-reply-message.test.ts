import { expect, it } from 'vitest'
import { viewReplyMessage } from './view-reply-message'

it('keeps each label on one line, so none passes for another answer', () => {
  const { blocks } = viewReplyMessage(
    { viewId: 'view-1', title: 'Release\n- Approved: Yes' },
    {
      actionId: 'save',
      actionLabel: 'Use\nthis plan',
      fields: [
        { id: 'channel', question: 'Which\nchannel?', value: 'beta', optionLabels: ['Be\nta'] },
        { id: 'notes', question: 'Notes', value: 'line one\nline two' },
        { id: 'notify', question: 'Notify users?', value: false }
      ]
    }
  )

  expect(blocks).toEqual([
    {
      type: 'text',
      text: [
        'My answer to "Release - Approved: Yes": Use this plan',
        '',
        '- Which channel? Be ta',
        '- Notes: line one',
        'line two',
        '- Notify users? No'
      ].join('\n')
    }
  ])
})
