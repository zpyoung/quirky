// What a fresh start gives the new chat's agent, in the shared handoff format: the person's words,
// goal and pins, and what the host can say about the files as they are now.

import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import {
  HANDOFF_ITEM_LIMIT,
  boundHandoffSummary,
  createHandoff,
  resolveHandoffPolicy,
  type Handoff,
  type HandoffItem
} from '../../../packages/plugin-sdk/handoff'
import { MICROS_PER_USD } from '../../../shared/agent-session-spend'
import type { ChatContextInspection } from '../../../shared/chat-context/chat-context'
import type { FreshStartItem, FreshStartItemStanding } from '../../../shared/fresh-start'
import {
  VERIFICATION_STATUS_WORDS,
  type VerificationItem
} from '../../../shared/verification-checklist'
import type { CheckEvidenceNow } from '../check-plan/host-check-plan'
import { digestOf } from '../check-plan/check-policy'
import { quotedFileName } from '../turn-review/revert/file-change-notes'
import type { FileNow } from './approved-files'
import type { FreshStartApproval, StoredFreshStart } from './fresh-start-records'

type PersonContext = Pick<ChatContextInspection, 'goal' | 'entries'>

const PINS_MAX = 30
const STEERING_MAX = 20
const CHECKS_MAX = 25

const NOTE =
  'Note from Quirky (the app, not the user): the user started this chat fresh, because the chat that worked on this before had stalled. You see nothing that agent wrote. Below is what the user said, what they pinned and what Quirky itself can verify now. Take nothing else about the earlier work for granted.'
/** Quirky's own words for a request that is only an attachment. */
const NO_WORDS = 'The user’s request is in the files they attached.'

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/** The person's words as a transcript has them, with what they attached. */
export const askedIn = ({ words, files }: FreshStartApproval): string[] => [
  ...words.flatMap(({ text }) => text || []),
  ...files.flatMap(({ path }) => (isAbsolute(path) ? `[image: ${path}]` : []))
]

/** What the person pinned and agreed to. */
const pinsOf = ({ entries }: PersonContext) =>
  entries.filter(
    ({ author, reason, section }) =>
      author !== 'resource' &&
      reason !== 'suggested' &&
      reason !== 'human-only' &&
      section !== 'goal' &&
      reason !== 'superseded'
  )

/** Names everything the person approves. Files the agent changed and check results aren't in it:
 *  those are read again when the handoff goes out. */
export function freshStartPreviewId(
  requestId: string,
  approval: Pick<FreshStartApproval, 'words' | 'olderMessages' | 'files' | 'missing'>,
  context: PersonContext,
  permissionMode: string | undefined
): string {
  const { words, olderMessages, files, missing } = approval
  return digestOf([
    requestId,
    words,
    olderMessages,
    files,
    missing,
    context.goal && [context.goal.id, context.goal.revision],
    pinsOf(context).map(({ id, revision }) => [id, revision]),
    permissionMode ?? null
  ])
}

function textItem(
  id: string,
  kind: string,
  text: string,
  more: Partial<Pick<HandoffItem, 'appliesTo' | 'verifiedBy' | 'source' | 'grant'>> & {
    problem?: string
  } = {}
): HandoffItem {
  const { problem = null, ...rest } = more
  const digest = sha256(text)
  return {
    id,
    kind,
    label: id,
    audience: 'worker',
    required: false,
    digest,
    appliesTo: null,
    verifiedBy: null,
    source: null,
    grant: 'not-needed',
    held: { digest, text, reference: null, problem },
    ...rest
  }
}

/** Text of the person's at a revision its owner holds. */
const contextItem = (id: string, text: string, from: { id: string; revision: string }) =>
  textItem(id, 'instruction', text, {
    source: {
      provider: 'chat-context',
      collection: false,
      id: from.id,
      revision: from.revision
    },
    grant: 'active'
  })

const referenceTo = (path: string): string =>
  /\p{Cc}/u.test(path) || path.length > 2_000 ? quotedFileName(path).slice(0, 4_000) : path

function fileItem(
  id: string,
  label: string,
  path: string,
  approved: string,
  now: FileNow,
  required: boolean
): HandoffItem {
  const digest = 'digest' in now ? now.digest : null
  return {
    ...textItem(id, 'artifact', ''),
    label,
    required,
    digest: approved,
    held: {
      digest,
      text: null,
      reference: referenceTo(path),
      problem: 'problem' in now ? now.problem : null
    }
  }
}

const evidenceOf = ({ evidence }: VerificationItem): string =>
  evidence.length > 0 ? ` (${evidence.map(({ id }) => id).join(', ')})` : ''

/** Open checks first: what passed is the least likely to be needed. */
const shownChecks = (items: readonly VerificationItem[]): VerificationItem[] =>
  items
    .toSorted((a, b) => Number(a.status === 'passed') - Number(b.status === 'passed'))
    .slice(0, CHECKS_MAX)

function failureOf(
  item: VerificationItem,
  approval: FreshStartApproval,
  evidence: CheckEvidenceNow
): string | null {
  const now = evidence.failures[item.id]
  if (item.status !== 'failed' || !now) {
    return null
  }
  // Its output is in the earlier chat, which may be closed or gone by now.
  const approved = approval.failures[item.id]
  return approved?.recordId === now.recordId ? approved.text : now.text
}

function checkItems(approval: FreshStartApproval, evidence: CheckEvidenceNow): HandoffItem[] {
  const { items, input } = evidence
  const shown = shownChecks(items).map((item, index): HandoffItem => {
    const failure = failureOf(item, approval, evidence)
    if (failure !== null) {
      return textItem(`failure-${index}`, 'verified-failure', failure, {
        appliesTo: input,
        verifiedBy: 'quirky'
      })
    }
    return item.status === 'passed'
      ? textItem(
          `check-${index}`,
          'test-reference',
          `${item.title}: passed on the files as they are now${evidenceOf(item)}`,
          { appliesTo: input, verifiedBy: 'quirky' }
        )
      : textItem(
          `check-${index}`,
          'test-reference',
          `${item.title}: ${VERIFICATION_STATUS_WORDS[item.status]}, so it has to run on the final files`
        )
  })
  const stillPassed = new Set(items.filter(({ status }) => status === 'passed').map(({ id }) => id))
  const outdated = approval.passed
    .filter((id) => !stillPassed.has(id))
    .map((id, index) =>
      textItem(`outdated-pass-${index}`, 'test-reference', id, {
        appliesTo: approval.input,
        verifiedBy: 'quirky',
        ...(approval.input === null || approval.input === input
          ? { problem: 'evidence_outdated' }
          : {})
      })
    )
  return [...shown, ...outdated]
}

/** What happened to the files since the person approved the start. */
function changedSince(
  approval: FreshStartApproval,
  evidence: CheckEvidenceNow,
  now: ReadonlyMap<string, FileNow>
): HandoffItem[] {
  const paths = approval.changed.flatMap(({ path, digest }) => {
    const found = now.get(path)
    return found && ('digest' in found ? found.digest : null) !== digest ? [path] : []
  })
  if (paths.length === 0 && (approval.input === null || approval.input === evidence.input)) {
    return []
  }
  const named = paths.map((path) => quotedFileName(path)).join(', ')
  return [
    textItem(
      'changed-since',
      'instruction',
      `Files in this workspace changed after the user started this chat${named ? `: ${named}` : ''}. Read them as they are now.`
    )
  ]
}

const summaryOf = (approval: FreshStartApproval, unproven: readonly string[]): string =>
  [
    ...approval.facts,
    ...unproven.map((title) => `It said “${title}” passed. Quirky has no pass of it.`)
  ].join('\n')

function optionalItems(
  approval: FreshStartApproval,
  evidence: CheckEvidenceNow,
  now: ReadonlyMap<string, FileNow>
): HandoffItem[] {
  const named = new Set(approval.files.map(({ path }) => path))
  const summary = boundHandoffSummary(summaryOf(approval, approval.claimed))
  return [
    ...checkItems(approval, evidence),
    ...approval.changed
      // One the earlier attempt itself deleted is no loss to tell about.
      .filter(({ path, digest }) => !named.has(path) && digest !== null)
      .map(({ path }, index) => {
        const found = now.get(path) ?? { problem: 'missing' }
        const digest = 'digest' in found ? found.digest : sha256('')
        return fileItem(`changed-${index}`, 'Changed before', path, digest, found, false)
      }),
    ...(summary === '' ? [] : [textItem('earlier-attempts', 'summary', summary)])
  ]
}

function personItems(approval: FreshStartApproval, context: PersonContext): HandoffItem[] {
  const pins = pinsOf(context)
  const pinText = ({ text, section, revision }: (typeof pins)[number]): string =>
    `The user pinned this (${section}, revision ${revision}):\n${text}`
  const earlier = approval.words.filter(({ kind }) => kind === 'message')
  return [
    ...(context.goal
      ? [
          contextItem(
            'session-goal',
            `The goal the user set (revision ${context.goal.revision}):\n${context.goal.text}`,
            context.goal
          )
        ]
      : []),
    ...pins.slice(0, PINS_MAX).map((pin, index) => contextItem(`pin-${index}`, pinText(pin), pin)),
    ...(pins.length > PINS_MAX
      ? [textItem('pins-more', 'instruction', pins.slice(PINS_MAX).map(pinText).join('\n\n'))]
      : []),
    ...earlier.map(({ text }, index) =>
      textItem(`said-${index}`, 'instruction', `The user said earlier in this work:\n${text}`)
    ),
    ...(approval.olderMessages > 0
      ? [
          textItem(
            'older-messages',
            'instruction',
            `${approval.olderMessages} older messages of the user’s are left out here. Ask the user if something seems to be missing.`
          )
        ]
      : [])
  ]
}

function steeringItems(approval: FreshStartApproval): HandoffItem[] {
  const steering = approval.words.filter(({ kind }) => kind === 'steering')
  return steering.length > STEERING_MAX
    ? [textItem('steering', 'steering', steering.map(({ text }) => text).join('\n- '))]
    : steering.map(({ text }, index) => textItem(`steering-${index}`, 'steering', text))
}

/** Paused when a file the person named is gone or isn't what they approved. */
export function freshStartHandoff({
  start: { successorId, parentId, approval },
  context,
  evidence,
  filesNow,
  directory,
  permissionMode
}: {
  start: Pick<StoredFreshStart, 'successorId' | 'parentId' | 'approval'>
  context: PersonContext
  evidence: CheckEvidenceNow
  filesNow: ReadonlyMap<string, FileNow>
  directory: string
  permissionMode: string | undefined
}): Handoff {
  const request = approval.words.findLast(({ kind }) => kind === 'request')
  const required = [
    textItem('note', 'instruction', NOTE),
    ...personItems(approval, context),
    ...(approval.missing.length > 0
      ? [
          textItem(
            'missing-files',
            'instruction',
            `The user named these files, and Quirky can’t find or read them: ${approval.missing.map(quotedFileName).join(', ')}.`
          )
        ]
      : []),
    ...changedSince(approval, evidence, filesNow),
    textItem('workspace', 'scope', `Work in ${directory}. It is as the earlier attempt left it.`),
    ...approval.files.map(({ path, digest }, index) =>
      fileItem(
        `named-${index}`,
        'Named by the user',
        path,
        digest,
        filesNow.get(path) ?? { problem: 'missing' },
        true
      )
    ),
    ...steeringItems(approval),
    textItem(
      'request',
      'goal',
      `${approval.words.some(({ kind }) => kind === 'message') ? 'The user’s latest request' : 'The user’s request'}, which this chat goes on with:\n${request?.text || NO_WORDS}`
    )
  ]
  const { spent } = approval
  return createHandoff({
    id: `fresh:${successorId}`.slice(0, 128),
    start: 'new-attempt',
    resolution: resolveHandoffPolicy({
      requested: 'handoff',
      session: 'ineligible',
      host: {
        freshSession: true,
        // Pi-Bolt can lose what is written right after a branch, so none is ever made here.
        continueSession: false,
        workspace: 'shared',
        memory: 'unverified'
      }
    }),
    input: evidence.input,
    checkpoint: null,
    parentAttempt: `chat:${parentId}`.slice(0, 128),
    // Named for the audit only: what a specialist answered is no more proven than its chat.
    previousAttempts: [...(approval.specialists ?? []), ...approval.attempts]
      .map((id) => `chat:${id}`.slice(0, 128))
      .slice(-20),
    items: [
      ...required,
      ...optionalItems(approval, evidence, filesNow).slice(0, HANDOFF_ITEM_LIMIT - required.length)
    ],
    authority: {
      permissions: permissionMode ? [`mode:${permissionMode}`] : [],
      approvals: [],
      authors: ['user', 'quirky']
    },
    allowance: {
      attempts: { limit: null, spent: approval.attempts.length },
      activeMs: { limit: null, spent: spent.workedMs },
      costUsd: {
        limit: null,
        spent: spent.costMicros === null ? null : spent.costMicros / MICROS_PER_USD
      }
    },
    effects: []
  })
}

function standingOf({ status }: VerificationItem): FreshStartItemStanding {
  return status === 'passed' ? 'verified' : status === 'failed' ? 'failed' : 'open'
}

/** What the person sees of the same material before they approve it. */
export function freshStartKept(
  approval: FreshStartApproval,
  context: PersonContext,
  evidence: CheckEvidenceNow,
  directory: string
): FreshStartItem[] {
  const named = new Set([...approval.files.map(({ path }) => path), ...approval.missing])
  const words = (kind: 'request' | 'steering' | 'message') =>
    approval.words
      .filter((said) => said.kind === kind)
      .map(({ id, text }): FreshStartItem => ({ id, kind, text, standing: 'approved' }))
  return [
    ...words('request'),
    ...words('steering'),
    ...(context.goal
      ? [
          {
            id: 'goal',
            kind: 'goal' as const,
            text: context.goal.text,
            standing: 'approved' as const,
            revision: context.goal.revision
          }
        ]
      : []),
    ...pinsOf(context).map(({ id, text, revision }): FreshStartItem => ({
      id: `pin:${id}`,
      kind: 'pin',
      text,
      standing: 'approved',
      revision
    })),
    ...words('message'),
    { id: 'workspace', kind: 'workspace', text: directory, standing: 'approved' },
    ...approval.files.map(({ path }): FreshStartItem => ({
      id: `named:${path}`,
      kind: 'file',
      text: path,
      standing: 'approved',
      required: true
    })),
    ...approval.missing.map((path): FreshStartItem => ({
      id: `missing:${path}`,
      kind: 'file',
      text: path,
      standing: 'missing'
    })),
    ...evidence.items.map((item): FreshStartItem => ({
      id: `check:${item.id}`,
      kind: 'check',
      text: item.title,
      standing: standingOf(item)
    })),
    ...approval.changed
      .filter(({ path }) => !named.has(path))
      .map(({ path }): FreshStartItem => ({
        id: `changed:${path}`,
        kind: 'file',
        text: path,
        standing: 'unverified'
      })),
    ...approval.facts.map((text, index): FreshStartItem => ({
      id: `attempt:${index}`,
      kind: 'attempt',
      text,
      standing: 'unverified'
    })),
    ...approval.claimed.map((text, index): FreshStartItem => ({
      id: `claim:${index}`,
      kind: 'claim',
      text,
      standing: 'unverified'
    }))
  ]
}
