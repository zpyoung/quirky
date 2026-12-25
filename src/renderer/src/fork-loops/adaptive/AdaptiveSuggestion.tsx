import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { translate } from '@/i18n/i18n'
import type { LoopObjectiveDraft } from '../../../../shared/fork-loops/adaptive-loop-api'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import type { LoopCaps } from '../../../../shared/fork-loops/loop-types'
import { goalText } from './adaptive-goal-text'
import { planSentences } from './AdaptivePlanPreview'
import type { KeptSetting, ObjectiveSuggestion } from './apply-objective-suggestion'

const SPINNER_DELAY_MS = 200

type SuggestionState =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'failed' }
  | { kind: 'ready'; suggestion: ObjectiveSuggestion }
  | { kind: 'applied'; kept: KeptSetting[] }

function keptLabel(setting: KeptSetting): string {
  switch (setting) {
    case 'goal':
      return translate('fork.loops.adaptive.suggest.setting.goal', 'goal')
    case 'constraints':
      return translate('fork.loops.adaptive.suggest.setting.constraints', 'constraints')
    case 'maxIterations':
      return translate('fork.loops.adaptive.suggest.setting.iterations', 'maximum iterations')
    case 'maxActiveMinutes':
      return translate('fork.loops.adaptive.suggest.setting.minutes', 'maximum active minutes')
    case 'maxCostUsd':
      return translate('fork.loops.adaptive.suggest.setting.cost', 'maximum cost')
  }
}

function notSuggestedLabel(setting: string): string | null {
  switch (setting) {
    case 'target':
      return translate('fork.loops.adaptive.suggest.setting.target', 'target')
    case 'constraints':
    case 'maxIterations':
    case 'maxActiveMinutes':
    case 'maxCostUsd':
      return keptLabel(setting)
    default:
      return null
  }
}

function commandsOf({ objective, constraints = [] }: AdaptiveLoopConfig): string[] {
  const probes = [
    ...(objective.kind === 'complete' ? objective.signals.map(({ probe }) => probe) : []),
    ...constraints.map(({ probe }) => probe)
  ]
  return [
    ...(objective.kind === 'complete' ? [] : [objective.metric.command]),
    ...probes.flatMap((probe) => ('command' in probe ? [probe.command] : []))
  ]
}

function capLines(caps: LoopCaps): string[] {
  return [
    ...(caps.maxIterations === undefined
      ? []
      : [`${keptLabel('maxIterations')}: ${caps.maxIterations}`]),
    ...(caps.maxActiveMinutes === undefined
      ? []
      : [`${keptLabel('maxActiveMinutes')}: ${caps.maxActiveMinutes}`]),
    ...(caps.maxCostUsd === undefined ? [] : [`${keptLabel('maxCostUsd')}: $${caps.maxCostUsd}`])
  ]
}

function SuggestionCard({
  suggestion,
  onUse,
  onDismiss
}: {
  suggestion: ObjectiveSuggestion
  onUse: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const missing = suggestion.notSuggested.flatMap((setting) => notSuggestedLabel(setting) ?? [])
  const title = translate('fork.loops.adaptive.suggest.title', 'Suggested settings')
  const { label, hint } = goalText(suggestion.adaptive.objective.kind)
  return (
    <SecuritySurface>
      <section
        aria-label={title}
        className="space-y-3 rounded-md border border-border bg-card p-3 text-card-foreground"
      >
        <h4 className="text-xs font-medium">{title}</h4>
        <p className="text-xs text-muted-foreground">{`${label}: ${hint}`}</p>
        <ul className="space-y-2">
          {commandsOf(suggestion.adaptive).map((command) => (
            <li key={command} className="space-y-1">
              <pre className="scrollbar-sleek overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs break-all whitespace-pre-wrap">
                {command}
              </pre>
              <p className="text-xs text-muted-foreground">
                {translate(
                  'fork.loops.adaptive.suggest.commandRuns',
                  'This command will run in the workspace.'
                )}
              </p>
            </li>
          ))}
        </ul>
        <ul className="space-y-1 text-xs text-muted-foreground">
          {planSentences(suggestion.adaptive).map((sentence) => (
            <li key={sentence} className="break-words">
              {sentence}
            </li>
          ))}
        </ul>
        {capLines(suggestion.caps).map((line) => (
          <p key={line} className="text-xs text-muted-foreground">
            {line}
          </p>
        ))}
        {missing.length === 0 ? null : (
          <p className="text-xs text-muted-foreground">
            {translate('fork.loops.adaptive.suggest.missing', 'Not suggested: {{settings}}', {
              settings: missing.join(', ')
            })}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={onUse}>
            {translate('fork.loops.adaptive.suggest.use', 'Use these settings')}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
            {translate('fork.loops.adaptive.suggest.dismiss', 'Dismiss')}
          </Button>
        </div>
      </section>
    </SecuritySurface>
  )
}

/** Asks the host for one suggestion when the user presses the button, and never on its own. */
export function AdaptiveSuggestion({
  canAsk,
  onAsk,
  onUse
}: {
  canAsk: boolean
  onAsk: () => Promise<LoopObjectiveDraft>
  onUse: (suggestion: ObjectiveSuggestion) => KeptSetting[]
}): React.JSX.Element {
  const [state, setState] = useState<SuggestionState>({ kind: 'idle' })
  const [showSpinner, setShowSpinner] = useState(false)
  const latest = useRef(0)
  const working = state.kind === 'working'

  useEffect(() => {
    if (!working) {
      setShowSpinner(false)
      return
    }
    const timer = setTimeout(() => setShowSpinner(true), SPINNER_DELAY_MS)
    return () => clearTimeout(timer)
  }, [working])

  const ask = async (): Promise<void> => {
    latest.current += 1
    const request = latest.current
    setState({ kind: 'working' })
    const reply = await onAsk().catch(() => null)
    if (request === latest.current) {
      setState(reply?.ok ? { kind: 'ready', suggestion: reply } : { kind: 'failed' })
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canAsk || working}
          onClick={() => void ask()}
        >
          {showSpinner ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
          {translate('fork.loops.adaptive.suggest.ask', 'Suggest from prompt')}
        </Button>
        <span className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.suggest.askHint',
            'Uses one short model call. Nothing is applied until you choose it.'
          )}
        </span>
      </div>
      {state.kind === 'failed' ? (
        <p role="status" className="text-xs text-status-warning-foreground">
          {translate(
            'fork.loops.adaptive.suggest.failed',
            'Could not suggest settings. Fill them in below.'
          )}
        </p>
      ) : null}
      {state.kind === 'ready' ? (
        <SuggestionCard
          suggestion={state.suggestion}
          onUse={() => setState({ kind: 'applied', kept: onUse(state.suggestion) })}
          onDismiss={() => setState({ kind: 'idle' })}
        />
      ) : null}
      {state.kind === 'applied' ? (
        <p role="status" className="text-xs text-muted-foreground">
          {state.kept.length === 0
            ? translate(
                'fork.loops.adaptive.suggest.applied',
                'Filled in the empty fields. Check them before you start.'
              )
            : translate(
                'fork.loops.adaptive.suggest.appliedKept',
                'Filled in the empty fields. Kept what you had set: {{settings}}.',
                { settings: state.kept.map(keptLabel).join(', ') }
              )}
        </p>
      ) : null}
    </div>
  )
}
