import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ChevronRight,
  Eye,
  Globe,
  Loader2,
  PencilLine,
  Search,
  SquareTerminal,
  XCircle,
  type LucideIcon
} from 'lucide-react'
import type { NativeChatToolCategory } from '../../../../../shared/fork-native-chat-coloring/native-chat-tool-category'
import { categorizeNativeChatTool } from '../../../../../shared/fork-native-chat-coloring/native-chat-tool-category'
import {
  formatNativeChatStepDuration,
  nativeChatWorkRunDurationMs,
  nativeChatWorkRunStartedAt,
  nativeChatWorkRunStepDurationMs
} from '../../../../../shared/native-chat-work-run-duration'
import {
  nativeChatWorkRunDisclosure,
  nativeChatWorkRunWorking
} from '../../../../../shared/native-chat-work-run-disclosure'
import {
  nativeChatWorkRunStepFailed,
  type NativeChatWorkRunStep
} from '../../../../../shared/native-chat-work-run-steps'
import {
  nativeChatWorkRunPhrases,
  summarizeNativeChatWorkRun,
  type NativeChatWorkRunPhrase
} from '../../../../../shared/native-chat-work-run-summary'
import type { NativeChatWorkDetail } from '../../../../../shared/native-chat-appearance-settings'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import {
  readStructuredAgentSessionItem,
  supportsStructuredAgentSessionItemDetail
} from '@/runtime/structured-agent-session-client'
import type { ChatBlock, RenderItemOf } from '../chat-turns'
import { useChatWorkRunProducerLabel } from '../chat-task-roster'
import type { ChatTranscriptSource } from '../chat-transcript-plan'
import { chatWorkRunSteps } from '../chat-work-run-steps'
import { useChatWorkRunOverride, useChatWorkRunRevealSetter } from '../chat-work-run-overrides'
import {
  ChatFindStepKeyProvider,
  useChatFindRunPublisher,
  useChatFindStepDisclosure,
  useChatFindStepTexts
} from '../chat-find-reveal'
import {
  chatCurrentLoadedOutput,
  chatFindStepVersion,
  chatWorkRunCallOutput,
  chatWorkRunCallText,
  type ChatFindStepWords,
  type ChatLoadedOutput
} from '../chat-find-step-text'
import { approvalReceiptWord } from './AskRow'
import { ChatBrowserRunPageButton } from './ChatBrowserPageButton'
import { useChatTurnEnv } from './chat-turn-env'

const CATEGORY_GLYPH: Record<NativeChatToolCategory, LucideIcon> = {
  read: Eye,
  write: PencilLine,
  exec: SquareTerminal,
  search: Search,
  net: Globe
}

const CATEGORY_TEXT: Record<NativeChatToolCategory, string> = {
  read: 'text-tool-read',
  write: 'text-tool-write',
  exec: 'text-tool-exec',
  search: 'text-tool-search',
  net: 'text-tool-net'
}

const CATEGORY_DOT: Record<NativeChatToolCategory, string> = {
  read: 'bg-tool-read',
  write: 'bg-tool-write',
  exec: 'bg-tool-exec',
  search: 'bg-tool-search',
  net: 'bg-tool-net'
}

function phraseWords(phrase: NativeChatWorkRunPhrase, count: number): string {
  const n = { count }
  switch (phrase) {
    case 'thought':
      return translate('components.chat.run.thought', 'thought')
    case 'ranCommands':
      return translate('components.chat.run.ranCommands', 'ran {{count}} commands', n)
    case 'readFiles':
      return translate('components.chat.run.readFiles', 'read {{count}} files', n)
    case 'editedFiles':
      return translate('components.chat.run.editedFiles', 'edited {{count}} files', n)
    case 'madeEdits':
      return translate('components.chat.run.madeEdits', 'made {{count}} edits', n)
    case 'searched':
      return translate('components.chat.run.searched', 'searched {{count}} patterns', n)
    case 'fetched':
      return translate('components.chat.run.fetched', 'fetched {{count}} pages', n)
    case 'usedTools':
      return translate('components.chat.run.usedTools', 'used {{count}} other tools', n)
    case 'usedSkills':
      return translate('components.chat.run.usedSkills', 'used {{count}} skills', n)
    case 'allowed':
      return translate('components.chat.run.allowed', 'allowed {{count}} requests', n)
    case 'denied':
      return translate('components.chat.run.denied', 'denied {{count}} requests', n)
    case 'decided':
      return translate('components.chat.run.decided', 'answered {{count}} requests', n)
    case 'cancelled':
      return translate('components.chat.run.cancelled', 'cancelled {{count}} requests', n)
  }
}

/** Ticks once a second while `active` and the element is on screen; other clocks stay still. */
function useVisibleNow(ref: React.RefObject<HTMLElement | null>, active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    const element = ref.current
    if (!active || !element || typeof IntersectionObserver === 'undefined') {
      return
    }
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry?.isIntersecting ?? true)
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [active, ref])
  useEffect(() => {
    if (!active || !visible) {
      return
    }
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active, visible])
  return now
}

function stepMeta(step: Extract<NativeChatWorkRunStep, { kind: 'tool' }>): {
  text: string | null
  bad: boolean
} {
  if (step.exitCode !== undefined && step.exitCode !== 0) {
    return {
      text: translate('components.chat.run.exitCode', 'exit {{code}}', { code: step.exitCode }),
      bad: true
    }
  }
  if (step.testFailed === true && step.outcome === 'completed') {
    return {
      text:
        step.failedTests === undefined
          ? translate('components.chat.turn.callFailed', 'Failed')
          : translate('components.chat.run.failedCount', '{{count}} failed', {
              count: step.failedTests
            }),
      bad: true
    }
  }
  switch (step.outcome) {
    case 'failed':
      return { text: translate('components.chat.turn.callFailed', 'Failed'), bad: true }
    case 'interrupted':
      return { text: translate('components.chat.turn.callInterrupted', 'Interrupted'), bad: true }
    case 'unverifiable':
      return { text: translate('components.chat.run.callUnverifiable', 'Unverifiable'), bad: true }
    case 'running':
      return { text: translate('components.chat.turn.callRunning', 'Running'), bad: false }
    case 'completed':
      return {
        text: formatNativeChatStepDuration(nativeChatWorkRunStepDurationMs(step)),
        bad: false
      }
  }
}

const FIND_STEP_WORDS: ChatFindStepWords = { approvalDecision: approvalReceiptWord }

const NO_LOADED_OUTPUTS: ReadonlyMap<string, ChatLoadedOutput> = new Map()

/** One call: its glyph, name and argument, then its command and bounded output. A failed call
 *  opens on its output; any other opens on click, or while find shows a match inside. */
function CallStep({
  step,
  call,
  loadedOutput,
  onLoadedOutput
}: {
  step: Extract<NativeChatWorkRunStep, { kind: 'tool' }>
  call: RenderItemOf<'tool-call'>
  /** The full output, once the reader loaded it for this call's current item; held by the run
   *  so find searches it. */
  loadedOutput: string | undefined
  onLoadedOutput: (stepKey: string, loaded: ChatLoadedOutput) => void
}): React.JSX.Element {
  const { sessionId, target } = useChatTurnEnv()
  const failed = nativeChatWorkRunStepFailed(step)
  const { open, onToggle } = useChatFindStepDisclosure(failed, step.key)
  const [loading, setLoading] = useState(false)
  const category = categorizeNativeChatTool(step.name)
  const Glyph = failed ? XCircle : category ? CATEGORY_GLYPH[category] : null
  const meta = stepMeta(step)
  const { name, arg, command, shell } = chatWorkRunCallText(step.name, step.input)
  const output = chatWorkRunCallOutput(call, loadedOutput)
  const truncated = loadedOutput === undefined && call.body.output?.truncated === true
  const loadFull = useCallback(async () => {
    const version = chatFindStepVersion({ kind: 'call', call })
    setLoading(true)
    try {
      if (!(await supportsStructuredAgentSessionItemDetail(target))) {
        return
      }
      const item = await readStructuredAgentSessionItem(target, sessionId, call.itemId)
      if (item?.body.kind === 'tool-call' && item.body.output) {
        onLoadedOutput(step.key, { version, output: item.body.output.head })
      }
    } finally {
      setLoading(false)
    }
  }, [call, onLoadedOutput, sessionId, step.key, target])
  return (
    <li
      data-run-step="tool"
      data-call-state={step.outcome}
      data-step-failed={failed || undefined}
      data-chat-find-step={step.key}
    >
      <details open={open} onToggle={onToggle}>
        <summary className="-ml-1.5 flex cursor-pointer list-none items-center gap-2 rounded-md px-1.5 py-0.5 text-sm hover:bg-accent/20 [&::-webkit-details-marker]:hidden">
          {Glyph ? (
            <Glyph
              aria-hidden="true"
              className={cn(
                'size-3.5 shrink-0',
                failed ? 'text-agent-failed' : category ? CATEGORY_TEXT[category] : ''
              )}
            />
          ) : (
            <span className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span data-chat-find-field="name" className="shrink-0 text-chat-foreground">
            {name}
          </span>
          {arg ? (
            <span
              data-chat-find-field="arg"
              className="min-w-0 flex-1 truncate font-mono text-xs text-chat-foreground-faint"
              title={arg}
            >
              {arg}
            </span>
          ) : (
            <span className="flex-1" />
          )}
          {meta.text ? (
            <span
              className={cn(
                'shrink-0 text-xs',
                meta.bad ? 'text-agent-failed' : 'text-chat-foreground-faint'
              )}
            >
              {meta.text}
            </span>
          ) : null}
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-3 shrink-0 text-chat-foreground-faint transition-transform motion-reduce:transition-none',
              open && 'rotate-90'
            )}
          />
        </summary>
        {open && (command !== '' || output !== '') ? (
          <div className="my-1 ml-5 flex flex-col gap-1 rounded-md bg-muted px-2 py-1 font-mono text-chat-code">
            {command !== '' ? (
              <pre
                data-chat-find-field="command"
                className={cn(
                  'whitespace-pre-wrap text-chat-foreground [overflow-wrap:anywhere]',
                  shell && "before:text-tool-exec before:content-['$_']"
                )}
              >
                {command}
              </pre>
            ) : null}
            {output !== '' ? (
              <pre
                data-chat-find-field="output"
                className="max-h-60 overflow-auto whitespace-pre-wrap text-muted-foreground scrollbar-sleek [overflow-wrap:anywhere]"
              >
                {output}
              </pre>
            ) : null}
            {truncated ? (
              <button
                type="button"
                className="self-start text-xs text-chat-foreground-faint hover:text-chat-foreground-strong disabled:opacity-50"
                disabled={loading}
                onClick={() => void loadFull()}
              >
                {translate('components.chat.run.loadFullOutput', 'Load full output')}
              </button>
            ) : null}
          </div>
        ) : null}
      </details>
    </li>
  )
}

function RunDots({
  categories,
  failed
}: {
  categories: readonly NativeChatToolCategory[]
  failed: boolean
}): React.JSX.Element | null {
  if (categories.length === 0 && !failed) {
    return null
  }
  return (
    <span className="ml-0.5 inline-flex shrink-0 gap-[3px]" aria-hidden="true">
      {categories.map((category) => (
        <i key={category} className={cn('size-1.5 rounded-full', CATEGORY_DOT[category])} />
      ))}
      {failed ? <i className="size-1.5 rounded-full bg-agent-failed" /> : null}
    </span>
  )
}

function RunHook(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 16 14"
      aria-hidden="true"
      className="mt-1 h-3.5 w-4 shrink-0 self-start text-chat-foreground-faint/50"
    >
      <path
        d="M15 1.5H9C5 1.5 2 4.5 2 8.5V14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

/**
 * A work run: one hooked line that summarizes its steps and discloses them, then one rail with
 * every shown step in source order. The line's counts and dots come from the same steps the rail
 * draws. What opens follows the run's state: see `nativeChatWorkRunDisclosure`. Find searches
 * the steps' text whether or not they draw, and opens the run to show a match.
 */
export function WorkRun({
  stepKeys,
  sources,
  boundaryAt,
  live,
  trailing,
  turnEnded,
  workDetail,
  renderBlock
}: {
  stepKeys: readonly string[]
  sources: ReadonlyMap<string, ChatTranscriptSource>
  /** The recorded time of what closed the run, from the plan. */
  boundaryAt: number | undefined
  /** The run's turn is still working, so the run keeps its live default until it settles. */
  live: boolean
  /** The live turn's last row: its header shows the spinner and the clock, as does a run whose
   *  step is still in progress. */
  trailing: boolean
  turnEnded: boolean
  workDetail: NativeChatWorkDetail
  /** Draws a thought, skill or answered approval as its own step. */
  renderBlock: (block: ChatBlock) => React.ReactNode
}): React.JSX.Element {
  const { target } = useChatTurnEnv()
  const listId = useId()
  const root = useRef<HTMLDivElement>(null)
  const header = useRef<HTMLDivElement>(null)
  const steps = useMemo(
    () => chatWorkRunSteps(stepKeys, sources, turnEnded),
    [sources, stepKeys, turnEnded]
  )
  const [override, setOverride] = useChatWorkRunOverride(stepKeys)
  const [loadedOutputs, setLoadedOutputs] = useState(NO_LOADED_OUTPUTS)
  const onLoadedOutput = useCallback((stepKey: string, loaded: ChatLoadedOutput) => {
    setLoadedOutputs((current) => new Map(current).set(stepKey, loaded))
  }, [])
  const findSteps = useChatFindStepTexts(stepKeys, sources, loadedOutputs, FIND_STEP_WORDS)
  const reveal = useChatWorkRunRevealSetter()
  useChatFindRunPublisher(root, { steps: findSteps.steps, reveal })
  const disclosure = nativeChatWorkRunDisclosure({ steps, live, workDetail, override })
  const working = nativeChatWorkRunWorking({ live, trailing, disclosure })
  const summary = summarizeNativeChatWorkRun(steps)
  const phrases = nativeChatWorkRunPhrases(summary)
    .map(({ phrase, count }) => phraseWords(phrase, count))
    .join(', ')
  const producer = useChatWorkRunProducerLabel(stepKeys, sources)
  // only a local chat's clock is the host's; a remote run omits its elapsed time
  const startedAt = target.kind === 'local' ? nativeChatWorkRunStartedAt(steps) : undefined
  const now = useVisibleNow(header, working && startedAt !== undefined)
  const durationMs = working ? null : nativeChatWorkRunDurationMs(steps, boundaryAt)
  const duration = formatNativeChatStepDuration(durationMs)
  const elapsed =
    working && startedAt !== undefined
      ? formatNativeChatStepDuration(Math.max(0, now - startedAt))
      : null
  const title = working
    ? translate('components.chat.run.working', 'Working')
    : duration
      ? translate('components.chat.run.workedFor', 'Worked for {{duration}}', { duration })
      : null
  const parts = [
    ...(producer ? [producer] : []),
    ...(title ? [title] : []),
    ...(elapsed ? [elapsed] : []),
    ...(phrases ? [title ? phrases : `${phrases.charAt(0).toUpperCase()}${phrases.slice(1)}`] : [])
  ]
  const shown = new Set(disclosure.visible)
  const calls = steps.flatMap((step) => {
    const source = sources.get(step.key)
    return source?.kind === 'call' ? [source.call] : []
  })
  return (
    <div
      ref={root}
      data-work-run=""
      data-run-producer={producer ?? undefined}
      data-run-live={working || undefined}
      data-chat-find-run=""
      data-chat-find-revision={findSteps.revision}
      className="flex min-w-0 flex-col"
    >
      <div ref={header} className="flex min-w-0 items-center gap-1.5">
        <RunHook />
        <button
          type="button"
          aria-expanded={disclosure.expanded}
          aria-controls={disclosure.visible.length > 0 ? listId : undefined}
          onClick={() => setOverride(!disclosure.expanded)}
          className="group/run flex min-w-0 items-center gap-1.5 rounded-md text-left text-sm text-chat-foreground-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {working ? (
            <Loader2
              aria-hidden="true"
              className="size-3.5 shrink-0 animate-spin text-agent-working motion-reduce:animate-none"
            />
          ) : null}
          <span className="min-w-0 truncate group-hover/run:text-chat-foreground-strong">
            {parts.length > 0
              ? parts.join(' · ')
              : translate('components.chat.turn.toolActivity', 'Tool activity')}
          </span>
          {summary.failed > 0 ? (
            <span className="shrink-0 text-agent-failed">
              {`· ${translate('components.chat.run.failedCount', '{{count}} failed', {
                count: summary.failed
              })}`}
            </span>
          ) : null}
          <RunDots categories={summary.categories} failed={summary.failed > 0} />
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
              disclosure.expanded && 'rotate-90'
            )}
          />
        </button>
        <ChatBrowserRunPageButton calls={calls} />
      </div>
      {disclosure.visible.length > 0 ? (
        <ol
          id={listId}
          className="mt-1 ml-[9px] flex min-w-0 flex-col gap-0.5 border-l-[1.5px] border-border py-0.5 pl-[15px]"
        >
          {steps.map((step) => {
            if (!shown.has(step.key)) {
              return null
            }
            const source = sources.get(step.key)
            if (step.kind === 'tool' && source?.kind === 'call') {
              return (
                <CallStep
                  key={step.key}
                  step={step}
                  call={source.call}
                  loadedOutput={chatCurrentLoadedOutput(loadedOutputs.get(step.key), source)}
                  onLoadedOutput={onLoadedOutput}
                />
              )
            }
            if (source?.kind === 'block') {
              return (
                <li key={step.key} data-run-step={step.kind} data-chat-find-step={step.key}>
                  <ChatFindStepKeyProvider value={step.key}>
                    {renderBlock(source.block)}
                  </ChatFindStepKeyProvider>
                </li>
              )
            }
            return null
          })}
          {!disclosure.expanded && disclosure.omitted > 0 ? (
            <li data-native-chat-find-skip="">
              <button
                type="button"
                className="text-xs text-chat-foreground-faint hover:text-chat-foreground-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setOverride(true)}
              >
                {translate('components.chat.run.showMoreSteps', 'Show {{count}} more steps', {
                  count: disclosure.omitted
                })}
              </button>
            </li>
          ) : null}
        </ol>
      ) : null}
    </div>
  )
}
