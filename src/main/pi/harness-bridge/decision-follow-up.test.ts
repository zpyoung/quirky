import { describe, expect, it } from 'vitest'
import { PRESENT_ANSWER_LENGTH } from '../../../shared/harness-bridge/harness-module-contracts'
import type { ViewReplyField } from '../../../shared/view-spec/view-interaction-types'
import { viewReplyMessage } from '../../../shared/view-spec/view-reply-message'
import type { ReportAnswer } from '../../native-chat/agent-session-wire/structured-agent-session-report-answers'
import {
  answersIn,
  followUpText,
  reportDigest,
  type AnsweredProposal,
  type Proposal
} from './decision-follow-up'

const ROWS = [
  { value: 'test', label: 'test · Add a test' },
  { value: 'fix', label: 'fix · Fix it', description: 'needs test' },
  { value: 'docs', label: 'docs · Write it down' }
]

/** The parts of a view that a person chooses from. */
const shown = ({ question = 'Which steps?', options = ROWS, cells = ['now', 'later'] } = {}) => ({
  title: 'Plan',
  interaction: { version: 1, mode: 'form', text: 'Which steps? Choose any.' },
  root: {
    type: 'stack',
    children: [
      { type: 'matrix', props: { columns: ['Before', 'After'], rows: [{ label: 'test', cells }] } },
      { type: 'field', props: { question: { id: 'choice', question, options } } }
    ]
  }
})

const PLAN: Proposal = {
  viewId: 'view-1',
  template: 'plan.v1',
  title: 'Plan',
  files: 'files-1',
  report: reportDigest(shown()),
  decision: {
    v: 1,
    choose: 'many',
    question: 'Which steps?',
    options: [
      { id: 'test', label: 'Add a test', needs: [] },
      { id: 'fix', label: 'Fix it', needs: ['test'] },
      { id: 'docs', label: 'Write it down', needs: [] }
    ],
    recommended: null,
    omitted: 0,
    revision: '4f2a91c'
  }
}

/** An answer as the chat stores it, with the words its message carries. */
function answered(
  ids: string[],
  {
    proposal = PLAN,
    labels = ids.map((id) => {
      const row = proposal.decision.options.find((option) => option.id === id)
      return `${id} · ${row?.label}`
    }),
    note,
    report = shown(),
    ...more
  }: Partial<AnsweredProposal> &
    Partial<ReportAnswer> & { labels?: string[]; note?: string; proposal?: Proposal } = {}
): AnsweredProposal {
  const fields: ViewReplyField[] = [
    { id: 'choice', question: 'Which steps?', value: ids, optionLabels: labels },
    ...(note === undefined ? [] : [{ id: 'note', question: 'Changes', value: note }])
  ]
  const reply = {
    viewVersion: 1,
    messageId: 'message-1',
    actionId: 'submit',
    actionLabel: 'Send this choice',
    fields
  }
  const [carried] = viewReplyMessage(
    { viewId: proposal.viewId, title: proposal.title },
    reply
  ).blocks
  return {
    proposal,
    newerReport: more.newerReport ?? false,
    tooLate: more.tooLate ?? false,
    answer: {
      reply,
      text: carried?.type === 'text' ? carried.text : '',
      report,
      superseded: more.superseded ?? false,
      wroteSince: more.wroteSince ?? false
    }
  }
}

const ASK_FIRST = 'Change nothing yet.'

describe('what the agent is told about a choice', () => {
  it('names the chosen rows, and every other one as not chosen', () => {
    const told = followUpText(answered(['fix', 'test']), 'files-1')
    expect(told).toContain('- Chosen: test, fix\n- Not chosen: docs')
    expect(told).toContain('Do only what they chose, as one piece of work.')
    expect(told).toContain('passes no check and answers no permission request')
    expect(told).toContain('full access')
    expect(told).not.toContain(ASK_FIRST)
  })

  it('minds no other order of the rows', () => {
    const report = shown({ options: ROWS.toReversed() })
    expect(followUpText(answered(['test'], { report }), 'files-1')).not.toContain(ASK_FIRST)
  })

  it('takes an empty choice for a choice', () => {
    const told = followUpText(answered([]), 'files-1')
    expect(told).toContain('- Chosen: (no item)\n- Not chosen: test, fix, docs')
    expect(told).toContain('Do none of the items.')
    expect(told).not.toContain('Do only what they chose')
  })

  it.each<[string, AnsweredProposal, string | null, string]>([
    ['a step without what it needs', answered(['fix']), 'files-1', 'fix needs test'],
    ['changed files', answered(['test']), 'files-2', 'Files in the workspace changed'],
    ['files nobody can read', answered(['test']), null, 'couldn’t tell whether files changed'],
    [
      'files that were unreadable before',
      answered(['test'], { proposal: { ...PLAN, files: null } }),
      'files-1',
      'couldn’t tell whether files changed'
    ],
    [
      'an agent that took over since',
      answered(['test'], { superseded: true }),
      'files-1',
      'Another agent asked this'
    ],
    [
      'a newer version of the report',
      answered(['test'], { newerReport: true }),
      'files-1',
      'newer version of this report'
    ],
    [
      'a question that was turned around',
      answered(['test'], { report: shown({ question: 'Which steps should be left out?' }) }),
      'files-1',
      'the question or its rows may mean something else'
    ],
    [
      'a row that was reworded under its id',
      answered([], {
        report: shown({
          options: [{ value: 'test', label: 'test · Delete the tests' }, ...ROWS.slice(1)]
        })
      }),
      'files-1',
      'the question or its rows may mean something else'
    ],
    [
      'a row that was taken away and not chosen',
      answered(['test'], { report: shown({ options: ROWS.slice(0, 2) }) }),
      'files-1',
      'the question or its rows may mean something else'
    ],
    [
      'a row Quirky never stored',
      answered(['deploy'], {
        labels: ['deploy · Ship it'],
        report: shown({ options: [...ROWS, { value: 'deploy', label: 'deploy · Ship it' }] })
      }),
      'files-1',
      'the question or its rows may mean something else'
    ],
    [
      'cells that changed places in the report above it',
      answered(['test'], { report: shown({ cells: ['later', 'now'] }) }),
      'files-1',
      'the question or its rows may mean something else'
    ],
    [
      'an answer the agent went on from unchecked',
      answered(['test'], { tooLate: true }),
      null,
      'Work went on after this answer'
    ]
  ])('sends the agent back to the person over %s', (_what, choice, files, because) => {
    const told = followUpText(choice, files)
    expect(told).toContain(ASK_FIRST)
    expect(told).toContain(because)
    expect(told).not.toContain('Do only what they chose')
    expect(told).not.toContain('deploy')
  })

  it('says which rows the person never saw', () => {
    const proposal = { ...PLAN, decision: { ...PLAN.decision, omitted: 4 } }
    expect(followUpText(answered(['test'], { proposal }), 'files-1')).toContain(
      'Not shown to them, so not covered: 4 more'
    )
  })

  it('lets the person’s own words stand beside the choice', () => {
    const own = 'wrote in their own words counts too'
    expect(followUpText(answered(['test'], { note: 'Keep the old one' }), 'files-1')).toContain(own)
    expect(followUpText(answered(['test'], { wroteSince: true }), 'files-1')).toContain(own)
    expect(followUpText(answered(['test']), 'files-1')).not.toContain(own)
  })
})

describe('the answers a message carries', () => {
  const other = answered(['docs'], { proposal: { ...PLAN, viewId: 'view-2', title: 'Other plan' } })
  const first = answered(['test'])

  it('finds each answer once, in the order of the message', () => {
    const message = `${other.answer.text}\n\n${first.answer.text}`
    expect(answersIn(message, [first, other])).toEqual([other, first])
    expect(answersIn('go on', [first, other])).toEqual([])
  })

  it('doesn’t take the start of a longer answer for a shorter one', () => {
    const noted = answered(['test'], {
      note: 'No, wait',
      proposal: { ...PLAN, viewId: 'view-3' }
    })
    expect(noted.answer.text.startsWith(first.answer.text)).toBe(true)
    expect(answersIn(noted.answer.text, [first, noted])).toEqual([noted])
    expect(answersIn(noted.answer.text, [first])).toEqual([])
  })

  it('takes the newer of two reports that were answered in the same words', () => {
    const newer = answered(['test'], { proposal: { ...PLAN, viewId: 'view-4' } })
    expect(answersIn(first.answer.text, [newer, first])).toEqual([newer])
  })

  it('ignores an answer that is only quoted in a line', () => {
    expect(answersIn(`The log says ${first.answer.text}`, [first])).toEqual([])
  })

  it('knows an answer that was cut off at the most a request may hold, and no other', () => {
    const long = answered(['test'], { note: 'x'.repeat(2 * PRESENT_ANSWER_LENGTH) })
    const whole = long.answer.text
    expect(answersIn(whole.slice(0, PRESENT_ANSWER_LENGTH), [long, first])).toEqual([long])
    expect(answersIn(whole.slice(0, 100), [long])).toEqual([])
  })
})
