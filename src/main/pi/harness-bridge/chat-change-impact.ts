// What depends on a change, for one Pi chat. Each question goes to the granted plugin with an index of
// the source as it is then. The pages of an answer end with the grant or the source it was made for.

import { randomBytes } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import {
  CHANGE_IMPACT_LIMITS,
  type ContractChange,
  type ImpactAnswer,
  type ImpactDetail,
  type ImpactPage,
  type ImpactQuestion,
  type ImpactRefusal,
  type ImpactStart,
  type ImpactUnavailable
} from '../../../shared/harness-bridge/change-impact-contract'
import { bounded } from '../../language-navigation/bounded-items'
import { isScriptFile } from '../../language-navigation/language-question'
import type { ChatCheckPlan } from '../../native-chat/check-plan/host-check-plan'
import { readContainedSource, sourceDirectoryCheck } from '../../plugins/contained-source-file'
import type { HarnessChat } from './chat-capabilities'
import { pathInWorkspace, type AgentEdits, type ChatLanguageTools } from './chat-language-tools'
import { changedContracts, containerOf, dropsModule, NO_OUTLINE } from './changed-contracts'
import {
  breaksUsers,
  collectImpact,
  type AskedImpact,
  type CollectedImpact,
  type HeldStep
} from './impact-answer'
import { ImpactIndex, ImpactIndexGone } from './impact-index'
import { IndexScope, isInPart } from './index-scope'
import { alternativesOf } from './impact-plugin-answers'
import type { ImpactProvider, ImpactProviderSource } from './impact-provider'
import { ownersOf } from './workspace-ownership'

/** Under the deadline of the request, so a question left out is named instead of the answer lost. */
const ASK_MS = 24_000
const ATTEMPTS = 3
const EDITED_FILES = 8
const QUESTIONS = 16
const ANSWERS_HELD = 4

type Held = {
  id: string
  provider: ImpactProvider
  generation: string
  view: IndexPart
  pages: HeldStep[]
  all: HeldStep[]
}
type Asked = { path: string; symbol: string; before: boolean; isSamePromise: boolean }
/** Nothing for the whole workspace. */
type IndexPart = { within?: string }
type Work = {
  index: ImpactIndex
  generation: string
  view: IndexPart
  root: string
  signal: AbortSignal
}
type Change = { contracts: ContractChange[]; asked: AskedImpact[]; gaps: string[] }

const unavailable = (reason: ImpactRefusal, detail?: string): ImpactUnavailable => ({
  status: 'unavailable',
  reason,
  ...(detail === undefined ? {} : { detail })
})
/** After these a smaller part may still be indexed, as in a behavior comparison. */
const TOO_LARGE = new Map([
  ['quota_exceeded', 'the index has no room for all of it'],
  ['timed_out', 'reading all of it took too long']
])
const isStart = ({ shown }: HeldStep) => shown.direction === 'start'
const quarter = CHANGE_IMPACT_LIMITS.answerBytes / 4

export class ChatChangeImpact {
  private readonly held = new Map<string, Held>()
  private readonly scope = new IndexScope()
  /** The plugin's reason for the last part that was too large. */
  private tooLarge: string | undefined

  constructor(
    private readonly source: ImpactProviderSource,
    private readonly chat: HarnessChat,
    private readonly workspaceId: string,
    private readonly tools: ChatLanguageTools
  ) {}

  /** Ends every cursor. */
  stop(): void {
    this.held.clear()
  }

  async available() {
    const standing = await this.source.standing(this.chat)
    return standing.status === 'ready'
      ? { status: 'ready' as const, provider: standing.provider.name }
      : standing
  }

  async ask(
    { question, start, missedEdits }: ImpactQuestion,
    signal: AbortSignal,
    checks: ChatCheckPlan | null
  ): Promise<ImpactAnswer> {
    const deadline = Date.now() + ASK_MS
    for (let attempt = 1; ; attempt += 1) {
      const standing = await this.source.standing(this.chat)
      if (standing.status !== 'ready') {
        this.stop()
        return standing
      }
      const root = await this.tools.root()
      if (typeof root !== 'string') {
        return unavailable(
          root.refused === 'peer_unsupported' ? 'peer-unsupported' : 'workspace-unavailable'
        )
      }
      const from = await this.startIn(root, start)
      if (from === 'outside') {
        return unavailable('not-found')
      }
      const edits = from ? null : await this.tools.edits(signal)
      if (edits?.length === 0) {
        return unavailable('no-edits')
      }
      const { provider } = standing
      const index = new ImpactIndex(this.source, this.chat, this.workspaceId, provider)
      const around = from
        ? 'path' in from && from.path
        : edits?.find(({ path }) => isScriptFile(path))?.path
      const part = this.scope.around(around || null)
      if (part === null) {
        return unavailable('not-indexed', this.tooLarge)
      }
      const view: IndexPart = part ? { within: part } : {}
      try {
        const now = await index.refresh(view, signal)
        if (now.status === 'unavailable' && TOO_LARGE.has(now.detail ?? '')) {
          this.tooLarge = now.detail
          this.scope.doesNotFit(part)
          // The next question goes on with a smaller part, or says that there is none.
          return { status: 'building', done: 0, total: 0 }
        }
        if (now.status !== 'ready') {
          return now
        }
        const work: Work = { index, generation: now.generation, view, root, signal }
        const change = edits
          ? await this.ofEdits(edits, work, deadline)
          : from && (await this.ofStart(question, from, work))
        if (!change) {
          return unavailable('not-found')
        }
        if (part) {
          change.gaps.push(`code outside ${part}, because ${TOO_LARGE.get(this.tooLarge ?? '')}`)
        }
        if (edits && missedEdits) {
          change.gaps.push('files changed by anything but the edit and write tools')
        }
        return await this.answered(change, work, edits, checks)
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof ImpactIndexGone)) {
          console.warn('[chat-change-impact] a question had no answer', error)
          return unavailable('failed')
        }
        // The grant, the plugin or the index was replaced meanwhile. Whatever stands now answers.
        this.stop()
        if (attempt === ATTEMPTS) {
          return unavailable('failed', 'the index kept changing')
        }
      }
    }
  }

  async more(cursor: string, signal: AbortSignal): Promise<ImpactPage> {
    const [id = '', from = ''] = cursor.split('.')
    const held = this.held.get(id)
    const refusal = await this.refusalOf(held, signal)
    return refusal ?? (held ? { status: 'ok', ...page(held, Number(from)) } : expired)
  }

  async expand(id: string, signal: AbortSignal): Promise<ImpactDetail> {
    const holders = [...this.held.values()].toReversed()
    const held = holders.find(({ all }) => all.some(({ shown }) => shown.id.startsWith(id)))
    const refusal = await this.refusalOf(held, signal)
    const found = held?.all.find(({ shown }) => shown.id.startsWith(id))
    if (refusal || !found) {
      return refusal ?? expired
    }
    const { raw, shown } = found
    const alternatives = bounded(alternativesOf(raw), 100, quarter)
    return {
      status: 'ok',
      step: shown,
      citations: raw.citations.map(({ role, path, contentDigest: version, range }) => ({
        role,
        path,
        line: range[0],
        endLine: range[2],
        version
      })),
      branches: bounded(raw.branches, 50, quarter).kept.map(({ kind, range }) => ({
        kind,
        line: range[0]
      })),
      effects: bounded(raw.effects, 50, quarter).kept.map(({ kind, name, range }) => ({
        kind,
        name,
        line: range[0]
      })),
      alternatives: alternatives.kept,
      alternativesOmitted: alternatives.omitted + raw.candidatesOmitted
    }
  }

  /** Why an answer may not be read on. Anything that isn't certainly the same ends all of them. */
  private async refusalOf(
    held: Held | undefined,
    signal: AbortSignal
  ): Promise<ImpactUnavailable | null> {
    const standing = await this.source.standing(this.chat)
    if (standing.status !== 'ready') {
      this.stop()
      return standing
    }
    if (!held) {
      return expired
    }
    const { provider } = standing
    const isSame =
      provider.pluginKey === held.provider.pluginKey &&
      provider.generation === held.provider.generation &&
      provider.projectKey === held.provider.projectKey
    const index = new ImpactIndex(this.source, this.chat, this.workspaceId, provider)
    const isCurrent =
      isSame &&
      (await index.isCurrent(held.generation, held.view, signal).catch(() => {
        signal.throwIfAborted()
        return false
      }))
    if (isCurrent && this.held.has(held.id)) {
      return null
    }
    this.stop()
    return expired
  }

  /** The question with its path as the workspace names it. */
  private async startIn(
    root: string,
    start: ImpactStart | null
  ): Promise<ImpactStart | null | 'outside'> {
    if (!start || !('path' in start)) {
      return start
    }
    const { path, symbol } = start
    const inside = await pathInWorkspace(
      root,
      isAbsolute(path) || path.startsWith('~/') ? path : join(root, path)
    )
    return inside === null ? 'outside' : { path: inside, ...(symbol ? { symbol } : {}) }
  }

  private async ofStart(
    question: ImpactQuestion['question'],
    start: ImpactStart,
    { index, generation, signal }: Work
  ): Promise<Change | null> {
    const answer = await index.ask(question, generation, start, signal)
    return answer.steps.length === 0
      ? null
      : { contracts: [], asked: [{ answer, before: false, isSamePromise: false }], gaps: [] }
  }

  /** What the agent's edits changed, and who depends on each of those names. */
  private async ofEdits(edits: AgentEdits, work: Work, deadline: number): Promise<Change> {
    const { index, generation, view, root, signal } = work
    const scripts = edits.filter(({ path }) => isScriptFile(path))
    const code = scripts.filter(({ path }) => isInPart(path, view.within ?? ''))
    const gaps: string[] = []
    if (scripts.length < edits.length) {
      gaps.push(
        `edited files without TypeScript or JavaScript in them: ${edits.length - scripts.length}`
      )
    }
    if (code.length < scripts.length) {
      gaps.push(`edited files outside ${view.within}: ${scripts.length - code.length}`)
    }
    if (code.length > EDITED_FILES) {
      gaps.push(`edited files after the first ${EDITED_FILES}: ${code.length - EDITED_FILES}`)
    }
    const contracts: ContractChange[] = []
    for (const { path, before } of code.slice(0, EDITED_FILES)) {
      if (!before) {
        gaps.push(`changes in ${path}, whose text from before the edits is not known`)
        continue
      }
      const old = await index.refresh({ within: path, overlays: [before] }, signal)
      if (old.status !== 'ready') {
        gaps.push(`changes in ${path}, whose text from before the edits could not be indexed`)
        continue
      }
      const was = (await index.outline(path, old.generation, signal)) ?? NO_OUTLINE
      const is = (await index.outline(path, generation, signal)) ?? NO_OUTLINE
      const read = await readContainedSource(root, path, sourceDirectoryCheck(root), signal)
      const text = read.kind === 'file' ? read.bytes.toString('utf8') : null
      const { changes, inferring } = changedContracts(path, was, is, text)
      contracts.push(...changes)
      if (inferring.length > 0) {
        gaps.push(
          `who uses ${inferring.join(', ')} of ${path}, if its type is inferred from what changed there`
        )
      }
      const isUnsaid = changes.length === 0 && text !== before.content
      if (isUnsaid || (text !== null && dropsModule(before.content, text))) {
        gaps.push(`edits in ${path} that change no declaration, such as an import or a comment`)
      }
    }
    const wanted = questionsOf(contracts)
    const asked: AskedImpact[] = []
    let whole: string | null = null
    let unasked = 0
    for (const { path, symbol, before, isSamePromise } of wanted) {
      if (asked.length >= QUESTIONS || Date.now() > deadline) {
        unasked += 1
        continue
      }
      if (before && whole === null) {
        // Only an index of the old text still knows who used a name that is gone.
        const overlays = code.flatMap(({ before: text }) => text ?? [])
        const old = await index.refresh({ ...view, overlays }, signal)
        whole = old.status === 'ready' ? old.generation : ''
      }
      const from = before ? whole : generation
      if (!from) {
        gaps.push(
          `who used ${symbol} of ${path}, because the text from before could not be indexed`
        )
        continue
      }
      const answer = await index.ask('change_impact', from, { path, symbol }, signal)
      asked.push({ answer, before, isSamePromise })
    }
    if (unasked > 0) {
      gaps.push(
        `users of the last ${unasked} changed names; ask about them by path and symbol, or again`
      )
    }
    return { contracts, asked, gaps }
  }

  private async answered(
    { contracts, asked, gaps }: Change,
    { index, generation, view, root, signal }: Work,
    edits: AgentEdits | null,
    checks: ChatCheckPlan | null
  ): Promise<ImpactAnswer> {
    const found = collectImpact(asked)
    const { provider } = index
    const changed = edits
      ? edits.map(({ path }) => path)
      : found.pages.filter(isStart).flatMap(({ shown }) => shown.at?.path ?? [])
    const covered = new Set([...changed, ...pathsOf(found)])
    const [owners, listed] = await Promise.all([
      ownersOf(root, changed, signal),
      checks?.covering([...covered].map((path) => join(root, path))) ?? []
    ])
    // The plugin could have lost its grant while the answer was put together.
    const still = await this.source.standing(this.chat)
    if (still.status !== 'ready' || still.provider.generation !== provider.generation) {
      throw new ImpactIndexGone('changed')
    }
    const held: Held = {
      id: randomBytes(12).toString('hex'),
      provider,
      generation,
      view,
      pages: found.pages,
      all: found.all
    }
    this.hold(held)
    const { kept, omitted } = bounded(contracts, CHANGE_IMPACT_LIMITS.contracts, quarter / 2)
    return {
      status: 'ok',
      provider: provider.name,
      generation,
      contracts: kept,
      contractsOmitted: omitted,
      ...page(held, 0),
      surfaces: found.surfaces.slice(0, 20),
      unaffected: found.unaffected,
      tests: found.tests,
      testsOmitted: found.testsOmitted,
      checks: listed.slice(0, CHANGE_IMPACT_LIMITS.checks),
      owners,
      gaps: [
        ...gaps,
        ...found.gaps,
        ...(provider.others.length > 0
          ? [`what ${provider.others.join(' and ')} would say, which can answer this too`]
          : [])
      ].slice(0, 20),
      offers: provider.offers
    }
  }

  private hold(held: Held): void {
    this.held.set(held.id, held)
    for (const oldest of this.held.keys()) {
      if (this.held.size <= ANSWERS_HELD) {
        break
      }
      this.held.delete(oldest)
    }
  }
}

const expired = unavailable('cursor-expired')

function page({ id, pages }: Held, from: number) {
  const { kept, omitted } = bounded(
    pages.slice(from).map(({ shown }) => shown),
    CHANGE_IMPACT_LIMITS.steps,
    CHANGE_IMPACT_LIMITS.answerBytes / 2
  )
  return {
    steps: kept,
    cursor: omitted > 0 ? `${id}.${from + kept.length}` : null,
    remaining: omitted
  }
}

const pathsOf = ({ pages, tests }: CollectedImpact): string[] => [
  ...pages.flatMap(({ shown }) => shown.at?.path ?? []),
  ...tests.map(({ path }) => path)
]

/** Names that broke come first. What holds a broken member broke too, for those who only import it. */
function questionsOf(contracts: readonly ContractChange[]): Asked[] {
  const asked = new Map<string, Asked>()
  const breaking = contracts.filter(breaksUsers)
  const quiet = contracts.filter((change) => !breaksUsers(change) && change.change !== 'added')
  for (const change of [...breaking, ...quiet]) {
    const { path, symbol } = change
    const isSamePromise = !breaksUsers(change)
    const before = change.change === 'removed'
    for (const name of isSamePromise ? [symbol] : [symbol, containerOf(symbol)]) {
      const key = `${path}#${name}`
      if (!asked.has(key)) {
        asked.set(key, { path, symbol: name, before, isSamePromise })
      }
    }
  }
  return [...asked.values()]
}
