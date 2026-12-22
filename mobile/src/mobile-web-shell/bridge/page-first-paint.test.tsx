import { Suspense, lazy, useEffect, type ComponentType, type PropsWithChildren } from 'react'
import { act } from 'react-test-renderer'
import { describe, expect, it } from 'vitest'
import { mountTreeAsync } from '../../test-support/mounted-react'
import {
  RouteScreenPaintProvider,
  createRouteScreenPaintReporter,
  reportAfterFirstPaint,
  withRouteScreenPaintReport
} from './page-first-paint'

function frames() {
  const queued = new Map<number, () => void>()
  let nextHandle = 0
  return {
    scheduler: {
      requestFrame: (callback: () => void) => {
        nextHandle += 1
        queued.set(nextHandle, callback)
        return nextHandle
      },
      cancelFrame: (handle: number) => {
        queued.delete(handle)
      }
    },
    tick: () => {
      const [handle, callback] = queued.entries().next().value ?? []
      if (handle !== undefined) {
        queued.delete(handle)
        callback?.()
      }
    },
    pending: () => queued.size
  }
}

describe('when the page says it has a frame', () => {
  it('waits for a frame boundary past the commit, never the same one', () => {
    const clock = frames()
    let reported = 0
    reportAfterFirstPaint(clock.scheduler, () => {
      reported += 1
    })
    expect(reported).toBe(0)
    clock.tick()
    expect(reported).toBe(0)
    clock.tick()
    expect(reported).toBe(1)
  })

  it('reports once and schedules nothing after it', () => {
    const clock = frames()
    reportAfterFirstPaint(clock.scheduler, () => {})
    clock.tick()
    clock.tick()
    expect(clock.pending()).toBe(0)
  })
})

function deferredRouteChunk() {
  let arrive: () => void = () => {}
  const chunk = new Promise<{ default: ComponentType<Record<string, unknown>> }>((resolve) => {
    arrive = () => resolve({ default: () => null })
  })
  return { chunk, arrive: () => arrive() }
}

function reporter() {
  const clock = frames()
  let posted = 0
  const report = createRouteScreenPaintReporter(clock.scheduler, () => {
    posted += 1
  })
  return { clock, report, posted: () => posted }
}

describe('a route that leaves before its frame lands', () => {
  it('takes its report back, so the shell never uncovers on a screen that went away', async () => {
    const { clock, report, posted } = reporter()
    const ScreenA = lazy(async () => withRouteScreenPaintReport({ default: () => null }))

    const tree = await mountTreeAsync(
      <RouteScreenPaintProvider report={report}>
        <Suspense fallback={null}>
          <ScreenA />
        </Suspense>
      </RouteScreenPaintProvider>
    )
    clock.tick()
    await act(async () => {
      tree.unmount()
    })
    clock.tick()
    clock.tick()
    expect(posted()).toBe(0)
    expect(clock.pending()).toBe(0)
  })

  it('hands the report to the screen that arrived while the last one was still owed a frame', () => {
    const { clock, report, posted } = reporter()
    report()
    clock.tick()
    report()
    clock.tick()
    expect(posted()).toBe(0)
    clock.tick()
    expect(posted()).toBe(1)
    clock.tick()
    expect(posted()).toBe(1)
    expect(clock.pending()).toBe(0)
  })

  it('leaves the next screen free to report, because a frame taken back was never spent', () => {
    const { clock, report, posted } = reporter()
    report()()
    const second = report()
    clock.tick()
    clock.tick()
    expect(posted()).toBe(1)
    second()
    report()
    clock.tick()
    clock.tick()
    expect(posted()).toBe(1)
  })
})

describe('which commit the page reports its frame from', () => {
  it('says nothing while the route chunk is still arriving', async () => {
    const route = deferredRouteChunk()
    const Screen = lazy(() => route.chunk.then(withRouteScreenPaintReport))
    let reports = 0
    let commitsAboveTheRouter = 0
    function WrapperAboveTheRouter({ children }: PropsWithChildren) {
      useEffect(() => {
        commitsAboveTheRouter += 1
      }, [])
      return children
    }
    await mountTreeAsync(
      <RouteScreenPaintProvider
        report={() => {
          reports += 1
          return () => undefined
        }}
      >
        <WrapperAboveTheRouter>
          <Suspense fallback={null}>
            <Screen />
          </Suspense>
        </WrapperAboveTheRouter>
      </RouteScreenPaintProvider>
    )
    expect(commitsAboveTheRouter).toBe(1)
    expect(reports).toBe(0)

    await act(async () => {
      route.arrive()
    })
    expect(reports).toBe(1)
  })
})
