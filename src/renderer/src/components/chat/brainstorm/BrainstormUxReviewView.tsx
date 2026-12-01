import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import {
  mockPinBlockId,
  parseBrainstormBlockId,
  type ParsedBlockId,
  type Thread
} from '../../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import type { AgentSessionBrainstormReadMockResult } from '../../../../../shared/rpc-contract/agent-session-brainstorm-params'
import { HtmlFrame } from '../panels/view-render/HtmlFrame'
import { BrainstormThreadBody } from './BrainstormThread'
import { useRequiredBrainstormEnv } from './brainstorm-env'
import { mockReviewDocument, readMockScreens } from './brainstorm-mock-document'
import { readBrainstormStep } from './brainstorm-projection'

type MockPin = { thread: Thread; number: number; at: Extract<ParsedBlockId, { kind: 'mock' }> }
type Verdict = 'looks-right' | 'needs-changes' | 'skip'
type LoadedMock =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'ready'; mock: AgentSessionBrainstormReadMockResult }

/** The pin key a click records: the frame, since the sandbox gives the review no element to name. */
const FRAME_PIN = 'frame'
const FALLBACK_SCREEN = 'main'
const FALLBACK_STATE = 'default'
const MOCK_FRAME_HEIGHT = 720

function mockPins(threads: readonly Thread[]): MockPin[] {
  const pins: MockPin[] = []
  for (const thread of threads) {
    const at = parseBrainstormBlockId(thread.blockId)
    if (at?.kind === 'mock') {
      pins.push({ thread, number: pins.length + 1, at })
    }
  }
  return pins
}

function ResolutionBadge({ thread }: { thread: Thread }): React.JSX.Element | null {
  if (!thread.resolution) {
    return null
  }
  return (
    <Badge variant="outline">
      {thread.resolution === 'addressed'
        ? translate('components.chat.brainstorm.threadAddressed', 'Addressed')
        : translate('components.chat.brainstorm.threadNotAddressed', 'Not addressed')}
    </Badge>
  )
}

/**
 * The wide UX review: the agent's mock in an interactive frame, a Comment mode that turns a click
 * into a pin, the pins as threads, and the verdict that answers the open mock-review step.
 */
export function BrainstormUxReviewView({
  stepId,
  onClose
}: {
  stepId: string
  onClose: () => void
}): React.JSX.Element {
  const { actions, state, steps } = useRequiredBrainstormEnv()
  const reviewEntry = steps.find((entry) => entry.body.stepId === stepId)
  const reviewStep = reviewEntry ? readBrainstormStep(reviewEntry.body.step) : null
  const reviewOpen = reviewEntry?.body.state === 'open'
  const versions = useMemo(() => {
    const known = new Set((state?.mocks ?? []).map((entry) => entry.version))
    if (reviewStep?.kind === 'mock-review') {
      known.add(reviewStep.version)
    }
    return [...known].sort((left, right) => right - left)
  }, [reviewStep, state?.mocks])
  const latest = versions[0] ?? 1
  const [version, setVersion] = useState(
    reviewStep?.kind === 'mock-review' ? reviewStep.version : latest
  )
  const [loaded, setLoaded] = useState<LoadedMock>({ kind: 'loading' })
  const [screenId, setScreenId] = useState<string | null>(null)
  const [stateName, setStateName] = useState<string | null>(null)
  const [visited, setVisited] = useState<ReadonlySet<string>>(new Set())
  const [mode, setMode] = useState<'interact' | 'comment'>('interact')
  const [viewport, setViewport] = useState<'desktop' | 'phone'>('desktop')
  const [showChanges, setShowChanges] = useState(false)
  const [newPin, setNewPin] = useState<{ xPct: number; yPct: number } | null>(null)
  const [pinText, setPinText] = useState('')
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    setLoaded({ kind: 'loading' })
    void actions.readMock(version).then((mock) => {
      if (live) {
        setLoaded(mock ? { kind: 'ready', mock } : { kind: 'failed' })
      }
    })
    return () => {
      live = false
    }
  }, [actions, version])

  const screens = useMemo(
    () => (loaded.kind === 'ready' ? readMockScreens(loaded.mock.screens) : []),
    [loaded]
  )
  const screen = screens.find((entry) => entry.id === screenId) ?? screens[0] ?? null
  const activeScreen = screen?.id ?? FALLBACK_SCREEN
  const activeState =
    (stateName !== null && screen?.states.includes(stateName) ? stateName : screen?.states[0]) ??
    FALLBACK_STATE
  useEffect(() => {
    if (screen) {
      setVisited((held) => (held.has(screen.id) ? held : new Set(held).add(screen.id)))
    }
  }, [screen])

  const changedBlocks = useMemo(() => {
    for (const entry of steps) {
      const step = readBrainstormStep(entry.body.step)
      if (step?.kind === 'mock-review' && step.version === version && step.changed) {
        return step.changed
      }
    }
    return null
  }, [steps, version])
  const document = useMemo(
    () =>
      loaded.kind === 'ready'
        ? mockReviewDocument(loaded.mock.html, {
            screen: screen?.id ?? null,
            state: screen ? activeState : null,
            changed: showChanges && changedBlocks ? changedBlocks.blocks : []
          })
        : '',
    [activeState, changedBlocks, loaded, screen, showChanges]
  )

  const pins = useMemo(() => mockPins(state?.threads ?? []), [state?.threads])
  const shownPins = pins.filter((pin) => pin.at.version <= version)
  const markers = shownPins.filter(
    (pin) =>
      pin.at.version === version && pin.at.screen === activeScreen && pin.at.state === activeState
  )
  const selectedPin = shownPins.find((pin) => pin.thread.id === selectedThreadId) ?? null

  const addPin = (): void => {
    const text = pinText.trim()
    if (newPin === null || text === '' || busy) {
      return
    }
    setBusy(true)
    const blockId = mockPinBlockId({
      version,
      screen: activeScreen,
      state: activeState,
      pin: FRAME_PIN,
      xPct: newPin.xPct,
      yPct: newPin.yPct
    })
    void actions
      .comment(blockId, text)
      .then((ok) => {
        if (ok) {
          setNewPin(null)
          setPinText('')
        }
      })
      .finally(() => setBusy(false))
  }

  const decide = (verdict: Verdict): void => {
    setBusy(true)
    void actions
      .submit(stepId, { kind: 'mock-review', verdict, visited: [...visited] })
      .then((ok) => {
        if (ok) {
          onClose()
        }
      })
      .finally(() => setBusy(false))
  }

  return (
    <section
      data-brainstorm-review="ux"
      aria-label={translate('components.chat.brainstorm.uxReviewTitle', 'UX review')}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          <ArrowLeft aria-hidden="true" />
          {translate('components.chat.brainstorm.backToChat', 'Brainstorm chat')}
        </Button>
        <h3 className="text-sm font-semibold">
          {translate('components.chat.brainstorm.uxReviewTitle', 'UX review')}
        </h3>
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={mode}
          aria-label={translate('components.chat.brainstorm.modeLabel', 'Mode')}
          onValueChange={(next) => {
            if (next === 'interact' || next === 'comment') {
              setMode(next)
              setNewPin(null)
            }
          }}
        >
          <ToggleGroupItem value="interact">
            {translate('components.chat.brainstorm.modeInteract', 'Interact')}
          </ToggleGroupItem>
          <ToggleGroupItem value="comment">
            {translate('components.chat.brainstorm.modeComment', 'Comment')}
          </ToggleGroupItem>
        </ToggleGroup>
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={viewport}
          aria-label={translate('components.chat.brainstorm.viewportLabel', 'Width')}
          onValueChange={(next) => {
            if (next === 'desktop' || next === 'phone') {
              setViewport(next)
            }
          }}
        >
          <ToggleGroupItem value="desktop">
            {translate('components.chat.brainstorm.viewportDesktop', 'Desktop')}
          </ToggleGroupItem>
          <ToggleGroupItem value="phone">
            {translate('components.chat.brainstorm.viewportPhone', 'Phone')}
          </ToggleGroupItem>
        </ToggleGroup>
        <Select
          value={String(version)}
          onValueChange={(next) => {
            setVersion(Number(next))
            setNewPin(null)
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={translate('components.chat.brainstorm.versionLabel', 'Mock version')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {versions.map((each) => (
              <SelectItem key={each} value={String(each)}>
                {each === latest
                  ? translate('components.chat.brainstorm.versionLatest', 'v{{version}} (latest)', {
                      version: each
                    })
                  : translate('components.chat.brainstorm.versionNumber', 'v{{version}}', {
                      version: each
                    })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-2">
          <Switch
            id="brainstorm-show-changes"
            checked={showChanges}
            disabled={changedBlocks === null}
            onCheckedChange={setShowChanges}
          />
          <Label htmlFor="brainstorm-show-changes">
            {translate('components.chat.brainstorm.showChanges', 'Show changes')}
          </Label>
        </div>
        {changedBlocks ? (
          <Badge variant="outline" className="max-w-full">
            <span className="truncate">{changedBlocks.summary}</span>
          </Badge>
        ) : null}
      </div>
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label={translate('components.chat.brainstorm.screensLabel', 'Screens')}
          className="flex w-48 shrink-0 flex-col gap-3 overflow-y-auto border-r border-border p-3 text-xs scrollbar-sleek"
        >
          {screens.map((entry) => (
            <div key={entry.id} className="flex flex-col gap-1">
              <p className="font-semibold text-foreground">{entry.title}</p>
              {(entry.states.length > 0 ? entry.states : [FALLBACK_STATE]).map((each) => {
                const current = entry.id === activeScreen && each === activeState
                const count = pins.filter(
                  (pin) =>
                    pin.at.version <= version && pin.at.screen === entry.id && pin.at.state === each
                ).length
                return (
                  <button
                    key={each}
                    type="button"
                    aria-current={current || undefined}
                    onClick={() => {
                      setScreenId(entry.id)
                      setStateName(each)
                      setNewPin(null)
                    }}
                    className={cn(
                      'flex items-center justify-between rounded px-2 py-1 text-left text-muted-foreground hover:bg-accent',
                      current && 'bg-accent text-foreground'
                    )}
                  >
                    <span>{each}</span>
                    {count > 0 ? <Badge variant="outline">{count}</Badge> : null}
                  </button>
                )
              })}
              {entry.id === activeScreen && entry.skipped.length > 0 ? (
                <p className="text-muted-foreground">
                  {translate('components.chat.brainstorm.skippedStates', 'Skipped: {{states}}', {
                    states: entry.skipped
                      .map((skipped) =>
                        skipped.reason ? `${skipped.state} (${skipped.reason})` : skipped.state
                      )
                      .join(', ')
                  })}
                </p>
              ) : null}
            </div>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 justify-center overflow-auto bg-muted/30 p-4 scrollbar-sleek">
          {loaded.kind === 'loading' ? (
            <p className="text-sm text-muted-foreground">
              {translate('components.chat.brainstorm.mockLoading', 'Loading the mock…')}
            </p>
          ) : loaded.kind === 'failed' ? (
            <p role="alert" className="text-sm text-destructive">
              {translate('components.chat.brainstorm.mockFailed', 'This mock could not be loaded.')}
            </p>
          ) : (
            <div
              className={cn(
                'relative h-fit max-w-full overflow-hidden rounded-md border border-border bg-background',
                viewport === 'phone' ? 'w-[390px]' : 'w-full max-w-4xl',
                mode === 'comment' && 'outline-2 outline-dashed outline-primary'
              )}
              data-brainstorm-mock-frame=""
            >
              <HtmlFrame
                html={document}
                interactive
                height={MOCK_FRAME_HEIGHT}
                title={translate('components.chat.brainstorm.mockFrameTitle', 'Mock under review')}
                {...(mode === 'comment'
                  ? {
                      onPoint: (point: { xPct: number; yPct: number }) => {
                        setNewPin(point)
                        setSelectedThreadId(null)
                      }
                    }
                  : {})}
              />
              {markers.map((pin) => (
                <button
                  key={pin.thread.id}
                  type="button"
                  data-brainstorm-pin={pin.thread.id}
                  aria-label={translate('components.chat.brainstorm.pinLabel', 'Pin {{number}}', {
                    number: pin.number
                  })}
                  onClick={() => setSelectedThreadId(pin.thread.id)}
                  style={{ left: `${pin.at.xPct}%`, top: `${pin.at.yPct}%` }}
                  className={cn(
                    'absolute grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-primary text-2xs text-primary-foreground',
                    pin.thread.resolution === 'addressed' && 'bg-status-success',
                    selectedThreadId === pin.thread.id && 'ring-2 ring-ring'
                  )}
                >
                  {pin.thread.resolution === 'addressed' ? '✓' : pin.number}
                </button>
              ))}
              {newPin ? (
                <span
                  aria-hidden="true"
                  style={{ left: `${newPin.xPct}%`, top: `${newPin.yPct}%` }}
                  className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-dashed border-primary"
                />
              ) : null}
            </div>
          )}
        </div>
        <aside
          aria-label={translate('components.chat.brainstorm.pinsLabel', 'Pins')}
          className="flex w-72 shrink-0 flex-col gap-2 overflow-y-auto border-l border-border p-3 text-xs scrollbar-sleek"
        >
          <h4 className="font-semibold uppercase tracking-wide text-muted-foreground">
            {translate('components.chat.brainstorm.pinsHeading', 'Pins · {{count}}', {
              count: shownPins.length
            })}
          </h4>
          {shownPins.length === 0 && newPin === null ? (
            <p className="text-muted-foreground">
              {translate(
                'components.chat.brainstorm.pinsEmpty',
                'No pins yet. Switch to Comment and click anywhere on the mock.'
              )}
            </p>
          ) : null}
          {shownPins.map((pin) => (
            <div key={pin.thread.id} className="flex flex-col gap-2">
              <button
                type="button"
                aria-pressed={selectedThreadId === pin.thread.id}
                onClick={() =>
                  setSelectedThreadId((held) => (held === pin.thread.id ? null : pin.thread.id))
                }
                className={cn(
                  'flex items-center gap-2 rounded-md border border-border px-2 py-1.5 text-left hover:bg-accent',
                  selectedThreadId === pin.thread.id && 'border-primary'
                )}
              >
                <span className="font-semibold">
                  {translate('components.chat.brainstorm.pinLabel', 'Pin {{number}}', {
                    number: pin.number
                  })}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {pin.thread.messages[0]?.text ?? ''}
                </span>
                <ResolutionBadge thread={pin.thread} />
                {pin.at.version < version ? (
                  <Badge variant="outline">
                    {translate('components.chat.brainstorm.pinFromVersion', 'from v{{version}}', {
                      version: pin.at.version
                    })}
                  </Badge>
                ) : null}
              </button>
              {selectedPin?.thread.id === pin.thread.id ? (
                <BrainstormThreadBody blockId={pin.thread.blockId} thread={pin.thread} />
              ) : null}
            </div>
          ))}
          {newPin ? (
            <div className="flex flex-col gap-2 rounded-md border border-dashed border-primary p-2">
              <p className="text-muted-foreground">
                {translate('components.chat.brainstorm.newPin', 'New pin at {{x}}%, {{y}}%', {
                  x: newPin.xPct,
                  y: newPin.yPct
                })}
              </p>
              <Textarea
                rows={3}
                value={pinText}
                disabled={busy}
                placeholder={translate(
                  'components.chat.brainstorm.pinPlaceholder',
                  'What looks off here?'
                )}
                aria-label={translate(
                  'components.chat.brainstorm.pinPlaceholder',
                  'What looks off here?'
                )}
                onChange={(event) => setPinText(event.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button type="button" size="xs" variant="ghost" onClick={() => setNewPin(null)}>
                  {translate('components.chat.brainstorm.pinCancel', 'Cancel')}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  disabled={busy || pinText.trim() === ''}
                  onClick={addPin}
                >
                  {translate('components.chat.brainstorm.pinAdd', 'Add pin')}
                </Button>
              </div>
            </div>
          ) : null}
        </aside>
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border px-3 py-2">
        {reviewOpen ? null : (
          <span className="mr-auto text-xs text-muted-foreground">
            {translate(
              'components.chat.brainstorm.reviewAnswered',
              'This review has been answered.'
            )}
          </span>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy || !reviewOpen}
          onClick={() => decide('skip')}
        >
          {translate('components.chat.brainstorm.skipReview', 'Skip review')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || !reviewOpen}
          onClick={() => decide('needs-changes')}
        >
          {translate('components.chat.brainstorm.verdictNeedsChanges', 'Needs changes')}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy || !reviewOpen}
          onClick={() => decide('looks-right')}
        >
          {translate('components.chat.brainstorm.verdictLooksRight', 'Looks right')}
        </Button>
      </div>
    </section>
  )
}
