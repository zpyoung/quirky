import { z } from 'zod'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'
import type { AvatarTurnContext } from './avatar-gate-contract'
import type { CallFrame } from './avatar-gate-services'
import { mentionsWholeWord } from './avatar-turn-scope'

const CREATED = z.looseObject({
  ok: z.literal(true),
  value: z.looseObject({
    kind: z.literal('created'),
    issue: z.looseObject({ id: z.string() })
  })
})
const STATUS_EDIT = z.strictObject({
  id: z.string(),
  ifRevision: z.number().int(),
  status: z.enum(['done', 'canceled']),
  cancelReason: z.enum(['wont_do', 'duplicate', 'already_fixed', 'cannot_reproduce']).optional()
})
const UNSURE = /\b(?:if|unless|once|after|before|when|as soon as|not|never|don['’]t|do not)\b|\?/iu
const FILING_CONDITION = /^(?:only\s+)?(?:if|unless|once|before|after|when)\b/iu
const CLOSE_COMMAND = /^(?:please\s+)?(?:and\s+)?(?:close|complete|cancel|mark)\s/iu
const CLOSE_EXCLUSION =
  /\b(?:but|except|keep|leave|instead of|rather than|other than|apart from)\b/iu

function words(text: string): string[] {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
}

/** Matches dictated titles without allowing added words to expand the requested work. */
export function issueContentMatch(
  frame: CallFrame,
  input: Record<string, unknown>
): 'exact' | 'partial' | 'none' {
  if (frame.bot !== undefined || frame.turn?.origin !== 'user' || typeof input.title !== 'string') {
    return 'none'
  }
  const title = words(input.title)
  const request = ` ${words(frame.turn.userText ?? '').join(' ')} `
  if (title.length >= 3 && request.includes(` ${title.join(' ')} `)) {
    return 'exact'
  }
  const length = Math.min(4, title.length)
  return length >= 3 &&
    title.some(
      (_, index) =>
        index + length <= title.length &&
        request.includes(` ${title.slice(index, index + length).join(' ')} `)
    )
    ? 'partial'
    : 'none'
}

/** An explicit filing instruction can refer to dictated content without repeating its project. */
export function requestsIssueFiling(
  frame: CallFrame,
  params: z.infer<typeof PluginRunActionParams>
): boolean {
  if (params.name !== 'create' || frame.bot !== undefined || frame.turn?.origin !== 'user') {
    return false
  }
  const text = frame.turn.userText ?? ''
  if (
    /\b(?:do not|don['’]t|never|not(?:\s+to)?)\s+(?:file|create)\b|\bno\s+(?:filing|issues)\b/iu.test(
      text
    )
  ) {
    return false
  }
  return text.split(/[.!;\n]+/u).some((sentence) => {
    const parts = sentence
      .split(/,|\b(?:and|then)\b/iu)
      .map((part) => part.trim())
      .filter(Boolean)
    return parts.some((instruction, index) => {
      return (
        /^(?:please\s+)?file it\b/iu.test(instruction) &&
        unconditionalIssueRequest(instruction) &&
        !FILING_CONDITION.test(parts[index + 1] ?? '') &&
        !parts.slice(0, index).some((prefix) => FILING_CONDITION.test(prefix))
      )
    })
  })
}

/** A project mention needs an unnegated instruction containing the issue's own title. */
export function requestsScopedIssue(frame: CallFrame, title: unknown): boolean {
  const text = frame.turn?.userText ?? ''
  if (
    frame.bot !== undefined ||
    frame.turn?.origin !== 'user' ||
    typeof title !== 'string' ||
    /\b(?:do not|don['’]t|never|not(?:\s+to)?)\s+(?:file|create)\b|\bno\s+(?:filing|issues)\b/iu.test(
      text
    ) ||
    /\b(?:says?|said|wrote|writes?|suggests?|suggested|reports?|reported)\s*:|^\s*[“”"`>]/imu.test(
      text
    )
  ) {
    return false
  }
  const titleWords = words(title)
  if (titleWords.length < 3) {
    return false
  }
  const titlePattern = new RegExp(
    `(?<![\\p{L}\\p{N}])${titleWords.join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`,
    'iu'
  )
  return text.split(/[.!;\n]+/u).some((clause) => {
    if (!titlePattern.test(clause.normalize('NFKC'))) {
      return false
    }
    const instruction = clause.normalize('NFKC').replace(titlePattern, 'requested-title').trim()
    const filing = /^(?:please\s+)?(?:and\s+)?(?:file|create)\b/iu.test(clause.trim())
    if (filing) {
      return unconditionalIssueRequest(instruction)
    }
    return (
      /^(?:please\s+)?(?:and\s+)?(?:build|implement|fix|change|add|remove|show|make|update|remember)\b/iu.test(
        clause.trim()
      ) && unconditionalIssueRequest(instruction)
    )
  })
}

function unconditionalIssueRequest(text: string): boolean {
  return !/\b(?:if|unless|once|before|after|when|as soon as)\b|\b(?:do not|don['’]t|never|not(?:\s+to)?)\s+(?:file|create|build|implement|fix|change|add|remove|show|make|update)\b|\bno\s+(?:filing|issues)\b|\?/iu.test(
    text
  )
}

/** A named workstream's explicit work request includes recording that work as an issue. */
export function requestsWorkstreamIssue(frame: CallFrame): boolean {
  const text = frame.turn?.userText ?? ''
  return (
    frame.bot === undefined &&
    frame.turn?.origin === 'user' &&
    unconditionalIssueRequest(text) &&
    /\bworkstream\b/iu.test(text) &&
    !/\b(?:says?|said|suggests?|suggested|reports?|reported)\s*:|\b(?:not|except|instead of|rather than|other than|apart from)\s+(?:the\s+)?[^:;.!?]*\bworkstream\b/iu.test(
      text
    ) &&
    /(?:^|[.!;:,]\s*|\b(?:and|then)\s+)(?:please\s+)?(?:it\s+)?(?:builds?|implement|fix|change|add|remove|show|make|update)\b/iu.test(
      text
    )
  )
}

function clauses(turn: AvatarTurnContext | null): string[] {
  if (turn?.origin !== 'user') {
    return []
  }
  return (turn.userText ?? '')
    .split(/(?<=[.!?])\s+|[;\n]|,?\s+(?:then|and)\s+(?=(?:file|create|close|cancel|mark)\b)/iu)
    .map((clause) => clause.trim())
}

function requestedStatus(clause: string, status: z.infer<typeof STATUS_EDIT>): boolean {
  const reason = status.cancelReason
  if (/\b(?:reopen|backlog|in.progress|priority|labels?)\b/iu.test(clause)) {
    return false
  }
  if (
    /^(?:please\s+)?(?:and\s+)?mark\s/iu.test(clause) &&
    !/\b(?:done|complete|canceled|cancelled)\b/iu.test(clause)
  ) {
    return false
  }
  if (status.status === 'canceled') {
    const reasons = {
      wont_do: /\b(?:not wanted|no longer wanted|changed my mind|won['’]t do|wont_do)\b/iu,
      duplicate: /\bduplicate\b/iu,
      already_fixed: /\b(?:already fixed|already built|already_fixed)\b/iu,
      cannot_reproduce: /\b(?:cannot reproduce|can['’]t reproduce|cannot_reproduce)\b/iu
    }
    if (
      reason === undefined ||
      /\b(?:done|complete|finish)\b/iu.test(clause) ||
      !reasons[reason].test(clause)
    ) {
      return false
    }
    clause = clause.replace(reasons[reason], '')
  } else if (
    reason !== undefined ||
    /\b(?:cancel(?:ed|led)?|not wanted|no longer wanted|duplicate|changed my mind|won['’]t do|wont_do|already fixed|already built|already_fixed|cannot reproduce|can['’]t reproduce|cannot_reproduce)\b/iu.test(
      clause
    )
  ) {
    return false
  }
  return !UNSURE.test(clause)
}

function directStatusCommand(clause: string): boolean {
  const command = clause
    .split(/\b(?:but|except|keep|leave|instead of|rather than|other than|apart from)\b/iu)[0]
    .trim()
  return /^(?:please\s+)?(?:and\s+)?(?:close|complete|cancel|mark)\s+(?:the\s+)?(?:merged\s+)?(?:issues?\s+)?[\p{L}][\p{L}\p{N}]*-\d+(?:\s*(?:,|and)\s*[\p{L}][\p{L}\p{N}]*-\d+)*(?:\s+in\s+[\p{L}\p{N}_.:/-]+)?(?:\s+(?:as\s+)?(?:done|complete|canceled|cancelled))?(?:\s*,?\s+(?:both|they)\s+are\s+merged)?(?:\s+(?:as|because(?:\s+it(?:['’]s|\s+is))?)\s+(?:a\s+)?(?:duplicate|not wanted|no longer wanted|already fixed|already built|cannot reproduce|can['’]t reproduce|won['’]t do|wont_do|already_fixed|cannot_reproduce))?[.!]?$/iu.test(
    command
  )
}

type CreatedIssue = {
  pluginKey: string
  turnId: string
  hostId: string
  projectKey: string
  id: string
  title: string
}

/** Binds a user's issue-status request to named IDs or an issue actually created in that turn. */
export class AvatarIssueRequests {
  private readonly created: CreatedIssue[] = []

  /** Records only successful creations, never previews, duplicates or failed writes. */
  record(frame: CallFrame, call: PreparedAvatarCall, result: unknown): void {
    if (
      frame.bot !== undefined ||
      frame.turn?.origin !== 'user' ||
      call.method !== 'plugins.runAction'
    ) {
      return
    }
    const params = PluginRunActionParams.safeParse(call.params)
    const saved = CREATED.safeParse(result)
    if (!params.success || params.data.name !== 'create' || !saved.success) {
      return
    }
    const title = params.data.input.title
    const text = frame.turn.userText ?? ''
    if (typeof title !== 'string' || /\b(?:do not|don't|never)\s+(?:file|create)\b/iu.test(text)) {
      return
    }
    this.created.push({
      pluginKey: params.data.pluginKey,
      turnId: frame.turn.turnId,
      hostId: frame.hostId,
      projectKey: params.data.projectKey,
      id: saved.data.value.issue.id,
      title
    })
  }

  /** No request authority survives its turn. */
  endTurn(turnId: string): void {
    for (let index = this.created.length - 1; index >= 0; index -= 1) {
      if (this.created[index].turnId === turnId) {
        this.created.splice(index, 1)
      }
    }
  }

  /** Only status fields gain consent; an attached title, description or label edit still holds. */
  requestsUpdate(
    frame: CallFrame,
    params: z.infer<typeof PluginRunActionParams>,
    projectInScope: boolean
  ): boolean {
    if (frame.bot !== undefined || frame.turn?.origin !== 'user') {
      return false
    }
    const edit = STATUS_EDIT.safeParse(params.input)
    if (!edit.success) {
      return false
    }
    const text = frame.turn.userText ?? ''
    if (/\b(?:says?|said|wrote|writes?|reports?|reported)\s*:|:\s*\n|^\s*[>`]/imu.test(text)) {
      return false
    }
    const commands = clauses(frame.turn)
    if (
      projectInScope &&
      commands.some((clause) => {
        const idIndex = clause.toLowerCase().lastIndexOf(edit.data.id.toLowerCase())
        if (idIndex === -1) {
          return false
        }
        return (
          CLOSE_COMMAND.test(clause) &&
          directStatusCommand(clause) &&
          mentionsWholeWord(clause, edit.data.id) &&
          !CLOSE_EXCLUSION.test(clause.slice(0, idIndex)) &&
          requestedStatus(clause, edit.data)
        )
      })
    ) {
      return true
    }
    const created = this.created.find(
      (issue) =>
        issue.pluginKey === params.pluginKey &&
        issue.turnId === frame.turn?.turnId &&
        issue.hostId === frame.hostId &&
        issue.projectKey === params.projectKey &&
        issue.id === edit.data.id
    )
    return (
      created !== undefined &&
      mentionsWholeWord(frame.turn.userText ?? '', created.title) &&
      commands.some(
        (clause, index) =>
          index > 0 &&
          /^(?:please\s+)?(?:and\s+)?(?:file|create)\s/iu.test(commands[index - 1]) &&
          mentionsWholeWord(commands[index - 1], created.title) &&
          /^(?:please\s+)?close it(?: again)?\b/iu.test(clause) &&
          requestedStatus(clause, edit.data)
      )
    )
  }
}
