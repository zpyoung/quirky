import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  QuirkyUninstallFinishAction,
  QuirkyUninstallPlan,
  QuirkyUninstallRunStepArgs,
  QuirkyUninstallStep
} from '../../../../../shared/uninstall/quirky-uninstall-types'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import {
  markQuirkyUninstallStepFailed,
  mergeQuirkyUninstallStepResult,
  runQuirkyUninstallSteps,
  shouldRemoveHookScriptsAfterAgentRetry
} from './quirky-uninstall-plan-state'

export type QuirkyUninstallPhase = 'idle' | 'running' | 'done'

export type QuirkyUninstallModel = {
  plan: QuirkyUninstallPlan | null
  loadFailed: boolean
  phase: QuirkyUninstallPhase
  runningStep: QuirkyUninstallStep | null
  /** `step` or `step:id` keys with a retry in flight. */
  retrying: ReadonlySet<string>
  start: () => void
  retry: (args: QuirkyUninstallRunStepArgs) => void
  reload: () => void
  finish: (action: QuirkyUninstallFinishAction) => void
}

export function quirkyUninstallRetryKey(step: QuirkyUninstallStep, id?: string): string {
  return id ? `${step}:${id}` : step
}

const failureDetail = (): string =>
  translate('settings.uninstall.stepFailed', 'Quirky could not finish this step.')

/** Loads the plan on mount (the collapsed summary names every part) and drives the step runner. */
export function useQuirkyUninstall(): QuirkyUninstallModel {
  const mountedRef = useMountedRef()
  const [plan, setPlan] = useState<QuirkyUninstallPlan | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [phase, setPhase] = useState<QuirkyUninstallPhase>('idle')
  const [runningStep, setRunningStep] = useState<QuirkyUninstallStep | null>(null)
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(() => new Set())
  const planRef = useRef<QuirkyUninstallPlan | null>(null)

  const applyPlan = useCallback((next: QuirkyUninstallPlan): void => {
    planRef.current = next
    setPlan(next)
  }, [])

  const reload = useCallback((): void => {
    setLoadFailed(false)
    window.api.quirkyUninstall.getPlan().then(
      (next) => {
        if (mountedRef.current) {
          applyPlan(next)
        }
      },
      (error) => {
        console.error('[uninstall] failed to read the uninstall plan:', error)
        if (mountedRef.current) {
          setLoadFailed(true)
        }
      }
    )
  }, [applyPlan, mountedRef])

  useEffect(() => {
    reload()
  }, [reload])

  const start = useCallback((): void => {
    const initial = planRef.current
    if (!initial || phase !== 'idle') {
      return
    }
    setPhase('running')
    void runQuirkyUninstallSteps(
      initial,
      (args) => window.api.quirkyUninstall.runStep(args),
      failureDetail(),
      (next, step) => {
        if (mountedRef.current) {
          applyPlan(next)
          setRunningStep(step)
        }
      }
    ).then(() => {
      if (mountedRef.current) {
        setPhase('done')
      }
    })
  }, [applyPlan, mountedRef, phase])

  const retry = useCallback(
    (args: QuirkyUninstallRunStepArgs): void => {
      const run = (stepArgs: QuirkyUninstallRunStepArgs): void => {
        const keys = stepArgs.only?.map((id) => quirkyUninstallRetryKey(stepArgs.step, id)) ?? [
          quirkyUninstallRetryKey(stepArgs.step)
        ]
        setRetrying((prev) => new Set([...prev, ...keys]))
        const fold = (update: (current: QuirkyUninstallPlan) => QuirkyUninstallPlan): void => {
          if (mountedRef.current && planRef.current) {
            // into the latest plan, since retries can finish out of order
            applyPlan(update(planRef.current))
          }
        }
        window.api.quirkyUninstall
          .runStep(stepArgs)
          .then(
            (next) => {
              fold((current) => mergeQuirkyUninstallStepResult(current, next, stepArgs))
              // the run kept the scripts for the agent that failed; now nothing uses them
              if (
                stepArgs.step === 'agent-hooks' &&
                mountedRef.current &&
                planRef.current &&
                shouldRemoveHookScriptsAfterAgentRetry(planRef.current)
              ) {
                run({ step: 'hook-scripts' })
              }
            },
            (error) => {
              console.error(`[uninstall] retry of ${stepArgs.step} failed:`, error)
              fold((current) => markQuirkyUninstallStepFailed(current, stepArgs, failureDetail()))
            }
          )
          .finally(() => {
            if (mountedRef.current) {
              setRetrying((prev) => new Set([...prev].filter((key) => !keys.includes(key))))
            }
          })
      }
      run(args)
    },
    [applyPlan, mountedRef]
  )

  const finish = useCallback((action: QuirkyUninstallFinishAction): void => {
    window.api.quirkyUninstall.finish(action).catch((error) => {
      console.error(`[uninstall] finish(${action}) failed:`, error)
      toast.error(translate('settings.uninstall.finishFailed', 'Quirky could not do that.'))
    })
  }, [])

  return { plan, loadFailed, phase, runningStep, retrying, start, retry, reload, finish }
}
