// `progress.v1`: how one request of the person stands. Everything in it is what Quirky recorded, so
// an agent can open it but can't say anything in it.

import { VERIFICATION_STATUS_WORDS } from '../../verification-checklist'
import type { NativeChatSubagentState } from '../../native-chat-types'
import type { CalloutProps, StatusListProps, ViewNode } from '../../view-spec/view-spec-types'
import { lineProblems, plainTextMarkdown } from '../report-plain-text'
import type { DrawnTemplate } from './coding-template'
import { recordedRow, type CheckRow, type RecordedChecks } from './recorded-checks'
import { calloutNodes, counted, leftOut } from './template-fields'

const SHOWN = 30
const IN_TEXT = 10

/** Work the agent handed to another one, as its own row in the chat says it went. */
export type DelegatedTask = {
  id: string
  label: string
  state: NativeChatSubagentState
  tokens?: number
  /** When its latest run started, and ended. */
  startedAt?: number
  settledAt?: number
}

/** The person sent another message, or no longer lets the chat's agent show reports, or this is the
 *  copy of the card in a fork of its chat, or there never was a message to follow. */
export type RequestEnding = 'new-message' | 'turned-off' | 'forked' | 'no-request'

/** What Quirky knows of the request a card belongs to, beside its checks. */
export type RequestStanding = {
  /** `stopped` is what a person or a newer message did; nobody asked for `interrupted`. */
  agent: 'working' | 'finished' | 'failed' | 'stopped' | 'interrupted' | 'lost'
  delegated: readonly DelegatedTask[]
  /** Why nothing more is read for it: from then on the card stays as it is. */
  ended: RequestEnding | null
}

const AGENT_WORDS = {
  working: 'The agent is working',
  finished: 'The agent finished its run',
  failed: 'The agent’s run failed',
  stopped: 'The agent was stopped',
  interrupted: 'The agent’s run was interrupted',
  lost: 'Quirky lost contact with the agent, so nobody knows how its run ended'
} as const satisfies Record<RequestStanding['agent'], string>

// A stored card is known to have ended by these words, so what one was ever written with has to stay.
const ENDED_WORDS = {
  'new-message': 'ended when you sent another message',
  'turned-off': 'ended when Reports was turned off',
  forked: 'ended when this chat was forked',
  'no-request': 'none, because this answers no message of yours'
} as const satisfies Record<RequestEnding, string>

export const updatesRow = ({ ended }: Pick<RequestStanding, 'ended'>) => ({
  key: 'Updates',
  value: ended ? ENDED_WORDS[ended] : 'kept current until your next message'
})

/** Whether the text of a card is its last. It has to end on the updates row. */
export const saysEnded = (summary: string): boolean =>
  Object.values(ENDED_WORDS).some((words) => summary.endsWith(words))

/** Whether a stored text stands above a card that Quirky fills in, still followed or not. */
export const isCardText = (summary: string): boolean =>
  saysEnded(summary) || summary.endsWith(updatesRow({ ended: null }).value)

/** In the order a reader needs them. */
const OPEN_CHECKS = [
  'failed',
  'pending',
  'stale',
  'canceled',
  'unavailable',
  'skipped',
  'unverified'
] as const
const TASK_STATES = {
  failed: { group: 'failed', state: 'bad' },
  working: { group: 'running', state: 'pending' },
  idle: { group: 'waiting', state: 'pending' },
  stopped: { group: 'canceled', state: 'warn' },
  unverifiable: { group: 'unavailable', state: 'warn' },
  completed: { group: 'finished', state: 'ok' }
} as const satisfies Record<
  NativeChatSubagentState,
  { group: string; state: StatusListProps['items'][number]['state'] }
>

/** Whether everything the card shows has ended, so nothing but new evidence can change it. */
export function isSettled(
  checks: RecordedChecks,
  { agent, delegated, ended }: RequestStanding
): boolean {
  return (
    (agent !== 'working' || ended !== null) &&
    delegated.every(({ state }) => TASK_STATES[state].state !== 'pending') &&
    (checks === null ||
      checks === 'unreadable' ||
      checks.items.every(({ status }) => status !== 'pending'))
  )
}

const amounts = (groups: readonly (readonly [number, string])[]): string[] =>
  groups.flatMap(([count, words]) => (count > 0 ? [`${count} ${words}`] : []))

function checksLine(checks: RecordedChecks): string {
  if (checks === 'unreadable') {
    return 'Checks: Quirky couldn’t read its record'
  }
  if (!checks || checks.items.length === 0) {
    return 'Checks: none recorded'
  }
  const total = checks.items.length + checks.omitted
  const open = OPEN_CHECKS.map(
    (status) =>
      [
        checks.items.filter((item) => item.status === status).length,
        VERIFICATION_STATUS_WORDS[status]
      ] as const
  )
  return [`Checks: ${total - checks.openCount} of ${total} passed`, ...amounts(open)].join(', ')
}

function delegatedLine(tasks: readonly DelegatedTask[]): string[] {
  if (tasks.length === 0) {
    return []
  }
  const groups = Object.entries(TASK_STATES).flatMap(([state, { group }]) =>
    state === 'completed'
      ? []
      : [[tasks.filter((task) => task.state === state).length, group] as const]
  )
  const finished = tasks.filter(({ state }) => state === 'completed').length
  return [
    [`Delegated work: ${finished} of ${tasks.length} finished`, ...amounts(groups)].join(', ')
  ]
}

function taskRow({ label, state, tokens }: DelegatedTask, at: number): CheckRow {
  const { group, state: shown } = TASK_STATES[state]
  return {
    label: lineProblems(label).length === 0 && label.trim() !== '' ? label : `Task ${at + 1}`,
    state: shown,
    detail: tokens ? `${group}, ${counted(tokens, 'token')}` : group
  }
}

function toneOf(settled: boolean, agent: RequestStanding['agent'], rows: readonly CheckRow[]) {
  const has = (state: CheckRow['state']): boolean => rows.some((row) => row.state === state)
  if (has('bad') || agent === 'failed') {
    return 'bad'
  }
  if (!settled) {
    return 'info'
  }
  return has('warn') || rows.length === 0 || agent !== 'finished' ? 'warn' : 'good'
}

function listed(id: string, title: string, rows: CheckRow[], total: number, noun: string) {
  const nodes: ViewNode[] =
    rows.length === 0
      ? []
      : [
          {
            type: 'section',
            id,
            props: { title },
            children: [{ type: 'status-list', props: { items: rows.slice(0, SHOWN) } }]
          },
          ...calloutNodes(
            `${id}-left-out`,
            'info',
            leftOut(total, Math.min(rows.length, SHOWN), noun, 'here')
          )
        ]
  const text = [
    ...rows.slice(0, IN_TEXT).map(({ label, detail }) => `${label} — ${detail}`),
    ...leftOut(total, Math.min(rows.length, IN_TEXT), noun, 'in this message')
  ].map((row) => `- ${plainTextMarkdown(row)}`)
  return { nodes, text: rows.length === 0 ? [] : [`${title}:\n\n${text.join('\n')}`] }
}

export function progressV1(checks: RecordedChecks, standing: RequestStanding): DrawnTemplate {
  const { agent, delegated } = standing
  const recorded = checks === 'unreadable' ? null : checks
  const checkRows = recorded?.items.map((item) => recordedRow(item, recorded)) ?? []
  const taskRows = delegated.map(taskRow)
  const lead = [
    agent === 'working' && standing.ended
      ? 'The agent was still working when updates ended'
      : AGENT_WORDS[agent],
    checksLine(checks),
    ...delegatedLine(delegated)
  ]
  const tone: CalloutProps['tone'] = toneOf(isSettled(checks, standing), agent, [
    ...checkRows,
    ...taskRows
  ])
  const checkList = listed(
    'checks',
    'Checks',
    checkRows,
    checkRows.length + (recorded?.omitted ?? 0),
    'check'
  )
  const taskList = listed('delegated', 'Delegated work', taskRows, taskRows.length, 'task')
  const source = [
    { key: 'Recorded by', value: 'Quirky, from this chat' },
    ...(recorded?.input.id ? [{ key: 'Files', value: recorded.input.id.slice(0, 12) }] : []),
    updatesRow(standing)
  ]
  return {
    ok: true,
    asksForChecks: true,
    nodes: [
      { type: 'callout', id: 'standing', props: { tone, text: `${lead.join('. ')}.` } },
      ...checkList.nodes,
      ...taskList.nodes,
      { type: 'kv', id: 'source', props: { items: source } }
    ],
    summary: [
      ...lead.map((line) => plainTextMarkdown(`${line}.`)),
      ...checkList.text,
      ...taskList.text,
      plainTextMarkdown(source.map(({ key, value }) => `${key}: ${value}`).join('. '))
    ].join('\n\n'),
    decision: null
  }
}
