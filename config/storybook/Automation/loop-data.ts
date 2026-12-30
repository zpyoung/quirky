import { useLayoutEffect, useState } from 'react'
import type { LoopHostApi } from '@/fork-loops/loop-host-api'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { AdaptiveLoopConfig } from '../../../src/shared/fork-loops/adaptive-objective'
import type { LoopSnapshot } from '../../../src/shared/fork-loops/loop-types'

export const timestamp = Date.UTC(2026, 4, 12, 10)
export const worktreeId = 'storybook-loop-worktree'
export const paneKey = 'storybook-loop-pane'

export function loopSnapshot(patch: Partial<LoopSnapshot> = {}): LoopSnapshot {
  return {
    id: 'storybook-loop',
    name: 'Improve search latency',
    worktreeId,
    tab: { tabId: 'storybook-loop-tab', paneKey },
    agent: 'codex',
    preset: 'until-done',
    state: 'running',
    config: {
      promptSource: { kind: 'repeat', body: 'Reduce search latency without changing results.' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'fresh',
      done: {},
      caps: { maxIterations: 6 },
      noProgress: true,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false
    },
    iterationsCompleted: 0,
    recentIterations: [],
    detached: false,
    skippedTicks: 0,
    activeMs: 0,
    ...patch
  }
}

export const improve: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'improve',
    metric: {
      label: 'Search latency',
      command: 'pnpm measure:search',
      timeoutSeconds: 45,
      unit: 'ms'
    },
    direction: 'decrease',
    minimumChange: 5,
    target: 100
  }
}

export const complete: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'complete',
    signals: [
      {
        id: 'search-tests',
        label: 'Search compatibility',
        required: true,
        runWhen: 'every-iteration',
        probe: { kind: 'command', command: 'pnpm test:search', timeoutSeconds: 60 }
      }
    ]
  }
}

export function adaptiveSnapshot(adaptive = improve): LoopSnapshot {
  const loop = loopSnapshot()
  return { ...loop, config: { ...loop.config, adaptive }, objective: { revision: 1 } }
}

export const never = (): Promise<never> => new Promise(() => {})

/** Install only this mounted story's host methods and store entries before mounting the surface. */
export function useLoopFixture(
  create: () => {
    methods?: Partial<LoopHostApi>
    store?: Partial<Pick<AppState, 'detectedAgentIds' | 'loopsById' | 'loopIdByPaneKey'>>
  }
): boolean {
  const [fixture] = useState(create)
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    const apiDescriptor = Object.getOwnPropertyDescriptor(window, 'api')
    const before = useAppStore.getState()
    const keys = ['detectedAgentIds', 'loopsById', 'loopIdByPaneKey'] as const
    const previous = Object.fromEntries(
      keys.filter((key) => Object.hasOwn(fixture.store ?? {}, key)).map((key) => [key, before[key]])
    )
    if (fixture.methods) {
      Object.defineProperty(window, 'api', {
        configurable: true,
        value: { ...window.api, loops: { ...window.api?.loops, ...fixture.methods } }
      })
    }
    if (fixture.store) {
      useAppStore.setState(fixture.store)
    }
    setReady(true)
    return () => {
      if (fixture.methods) {
        if (apiDescriptor) {
          Object.defineProperty(window, 'api', apiDescriptor)
        } else {
          Reflect.deleteProperty(window, 'api')
        }
      }
      if (fixture.store) {
        useAppStore.setState(previous)
      }
    }
  }, [fixture])
  return ready
}
