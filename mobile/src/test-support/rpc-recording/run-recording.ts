import { recordUnhandledRejections } from './unhandled-recording'
import {
  captureError,
  captureValue,
  observeSettlement,
  rejectedSettlement,
  type Settlement,
  type RecordedValue
} from './recording-values'
import type {
  MountAdapter,
  Recording,
  RecordingScenario,
  RecordingScheduler,
  MountedOperation
} from './recording-scenario'
import { ScriptedRpcTransport, type ScriptedClientWrapper } from './scripted-rpc-transport'
import { createWriteOrdinal } from './write-ordinal'

export async function runRecording(
  scenario: RecordingScenario,
  mount: MountAdapter,
  scheduler: RecordingScheduler,
  /** A transport to record through instead of straight at the scripted one; see its type. */
  wrapClient?: ScriptedClientWrapper
): Promise<Recording> {
  await scheduler.start()
  // One counter across requests, payloads and effects, so reordering between the three lists moves
  // a golden.
  const nextWriteOrdinal = createWriteOrdinal()
  const transport = new ScriptedRpcTransport(scheduler.elapsed, nextWriteOrdinal, wrapClient)
  const effects: { name: string; ordinal: number; value: RecordedValue }[] = []
  const settlements: Record<string, Settlement> = {}
  const recording: Recording = { scenario: scenario.id, checkpoints: [] }
  const effect = (name: string, value: unknown) => {
    effects.push({ name, ordinal: nextWriteOrdinal(), value: captureValue(value) })
  }
  const stopUnhandled = recordUnhandledRejections(effect)
  let mounted: MountedOperation | undefined
  const ids = new Set<string>()
  let advanced = 0
  let cleaned = false
  const teardown = async (): Promise<void> => {
    cleaned = true
    await mounted?.dispose()
    // Drain first: a close deferred to a due 0ms timer would otherwise look never-closed.
    await scheduler.flush()
    // Observe the registry: an unclosed builder-less stream writes nothing to the wire.
    const registered = transport.registeredStreams()
    if (registered.length) {
      effect('streams-registered-at-teardown', registered)
    }
    transport.dispose()
    // Teardown rejects what was still awaited, and cleanup has to see that too.
    await scheduler.flush()
  }
  try {
    mounted = mount({ client: transport.client, effect })
    for (const step of scenario.steps) {
      if ('action' in step) {
        if (ids.has(step.id)) {
          throw new Error(`Duplicate action: ${step.id}`)
        }
        ids.add(step.id)
        try {
          const value =
            step.action === 'disconnect'
              ? transport.disconnect()
              : step.action === 'cutover'
                ? transport.cutover()
                : mounted.action(step.action, step.args ?? {})
          observeSettlement(value, scheduler.elapsed, (state) => {
            settlements[step.id] = state
          })
        } catch (error) {
          settlements[step.id] = rejectedSettlement(error, scheduler.elapsed())
        }
      } else if ('complete' in step) {
        if (!step.optional || transport.outstanding(step.complete)) {
          transport.complete(step.complete, step.params, step.reply, step.reject)
        }
      } else if ('frame' in step) {
        const crash = transport.frame(step.frame, step.params, step.reply)
        if (crash) {
          // A listener that dies on a frame is an observation.
          effect('stream-listener-crash', {
            frame: step.frame,
            error: captureError(crash.error)
          })
        }
      } else if ('bind' in step) {
        if (!step.optional || transport.outstanding(step.request)) {
          transport.bind(step.bind, step.request, step.params)
        }
      } else if ('advance' in step) {
        advanced += step.advance
        await scheduler.advance(step.advance)
      }
      await scheduler.flush()
      if ('checkpoint' in step) {
        // Asserted, not recorded: it is the sum of the scripted advances.
        if (scheduler.elapsed() !== advanced) {
          throw new Error(
            `Checkpoint clock drifted: ${scenario.id} ${step.checkpoint} at ${scheduler.elapsed()}, scripted ${advanced}`
          )
        }
        recording.checkpoints.push({
          id: step.checkpoint,
          observation: {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a structured clone of recorded requests is recorded data.
            sender: structuredClone(transport.requests) as unknown as RecordedValue,
            payloads: structuredClone(transport.payloads),
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a structured clone of recorded settlements is recorded data.
            settlements: structuredClone(settlements) as unknown as RecordedValue,
            state: captureValue(mounted.state()),
            effects: structuredClone(effects)
          }
        })
      }
    }
    if (!recording.checkpoints.length) {
      throw new Error(`No checkpoints: ${scenario.id}`)
    }
    // Teardown runs on the recorded path so unmount leaks become a `cleanup` checkpoint; `state` is
    // captured before dispose.
    const beforeCleanup = effects.length
    const stateAtCleanup = captureValue(mounted.state())
    await teardown()
    if (effects.length !== beforeCleanup) {
      recording.checkpoints.push({
        id: 'cleanup',
        observation: {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a structured clone of recorded requests is recorded data.
          sender: structuredClone(transport.requests) as unknown as RecordedValue,
          payloads: structuredClone(transport.payloads),
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a structured clone of recorded settlements is recorded data.
          settlements: structuredClone(settlements) as unknown as RecordedValue,
          state: stateAtCleanup,
          effects: structuredClone(effects)
        }
      })
    }
    return recording
  } finally {
    try {
      if (!cleaned) {
        await teardown()
      }
    } finally {
      stopUnhandled()
      scheduler.stop()
    }
  }
}

export async function runRecordingMutant(
  scenario: RecordingScenario,
  mutatedMount: MountAdapter,
  scheduler: RecordingScheduler,
  baseline: Recording,
  project: (recording: Recording) => unknown = (recording) => recording
): Promise<{ verdict: 'killed' | 'survived'; recording: Recording }> {
  const recording = await runRecording(scenario, mutatedMount, scheduler)
  return {
    verdict:
      JSON.stringify(project(recording)) === JSON.stringify(project(baseline))
        ? 'survived'
        : 'killed',
    recording
  }
}
