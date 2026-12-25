import { afterEach, describe, expect, it } from 'vitest'
import type { AcceptanceSignal } from '../../shared/fork-loops/adaptive-objective'
import { createAdaptiveIterationDetails } from './adaptive-iteration-details'
import { LoopCheckpointStore } from './loop-checkpoint-store'
import {
  createCheckpointHarness,
  createWorkspace,
  removeCheckpointDirectories
} from './loop-checkpoint.test-support'
import { closeHarnessDatabases, PASS } from './loop-driver.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

describe('checkpoints of a loop that pays for its attempts', () => {
  it('never credits an attempt with the files that were restored over it', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n' })
    const score = (value: number) => () => workspace.write('score.txt', `${value}\n`)
    const h = createCheckpointHarness({
      workspace,
      paid: true,
      policy: { recovery: 'automatic' },
      work: [score(70), score(90), score(60)],
      measure: () => {
        h.state.clock += 1000
      },
      askEditors: () => {
        h.state.clock += 1000
      }
    })
    await h.run()

    expect(h.row()).toMatchObject({ iterationsCompleted: 3, restoreEpoch: 1 })
    expect(
      h.attempts.report(h.row()).attempts.map(({ n, disposition, verified, input }) => ({
        n,
        disposition,
        value: verified.measurement?.value,
        restored: input.restored
      }))
    ).toEqual([
      { n: 1, disposition: 'advanced', value: 70, restored: false },
      { n: 2, disposition: 'regressed', value: 90, restored: false },
      { n: 3, disposition: 'advanced', value: 60, restored: true }
    ])
    const details = createAdaptiveIterationDetails({
      store: h.store,
      judgments: () => new Map(),
      restores: h.recording.store
    })(h.row())
    expect(details.get('2.0')?.observations.map(({ value }) => value)).toEqual([
      { kind: 'reading', value: 90, unit: 'ms' }
    ])
    expect(details.get('2.0')?.decision?.explanation.current?.value).toBe(90)
  })

  it('compares work on restored files with what was restored, not with the attempt it undid', async () => {
    const workspace = createWorkspace('git', { 'passing.txt': '' })
    const passes = (names: string) => () => workspace.write('passing.txt', names)
    const signal = (id: string): AcceptanceSignal => ({
      id,
      label: id,
      required: true,
      runWhen: 'every-iteration',
      probe: { kind: 'command', command: id, timeoutSeconds: 60 }
    })
    const h = createCheckpointHarness({
      workspace,
      paid: true,
      policy: { recovery: 'automatic' },
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: { kind: 'complete', signals: [signal('unit'), signal('types')] }
      },
      work: [passes('unit'), passes('none'), () => undefined]
    })
    h.evidence.runCheck = async ({ done }) => ({
      ...PASS,
      pass: workspace.read('passing.txt').includes(done.check?.command ?? '')
    })
    await h.run()

    expect(h.row()).toMatchObject({ iterationsCompleted: 3, restoreEpoch: 1 })
    expect(
      h.attempts
        .report(h.row())
        .attempts.map(({ disposition, input }) => [disposition, input.restored])
    ).toEqual([
      ['unchanged', false],
      ['regressed', false],
      ['unchanged', true]
    ])
  })

  it('does not start the first filed attempt from a restore that earlier work built on', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n' })
    const score = (value: number) => () => workspace.write('score.txt', `${value}\n`)
    const before = createCheckpointHarness({
      workspace,
      policy: { recovery: 'automatic' },
      work: [score(70), score(90), score(60), score(50)]
    })
    await before.run()
    expect(before.row()).toMatchObject({ iterationsCompleted: 4, restoreEpoch: 1 })

    before.state.clock += 1000
    const { config } = before.row()
    before.store.updateLoop('loop-1', { config: { ...config, caps: { maxIterations: 5 } } })
    const after = createCheckpointHarness({
      workspace,
      paid: true,
      database: before.database,
      profile: before.profile,
      work: [score(40)]
    })
    await after.run()
    expect(after.attempts.report(after.row()).attempts).toMatchObject([
      { n: 5, input: { restored: false, parentCheckpoint: expect.not.stringContaining(':') } }
    ])
  })

  /** The second turn makes things worse and outlasts its time, and nobody sees its agent stop. */
  async function runTurnThatDoesNotStop() {
    const workspace = createWorkspace('git', { 'score.txt': '100\n', 'app.txt': 'first\n' })
    const h = createCheckpointHarness({
      workspace,
      paid: true,
      policy: { recovery: 'automatic' },
      config: { caps: { maxActiveMinutes: 10 }, budget: { required: ['time'] } },
      work: [() => workspace.write('score.txt', '70\n')]
    })
    h.runtime.closeTerminalTab.mockRejectedValue(new Error('the host did not answer'))
    h.steps.push(({ signal }) => {
      workspace.write('score.txt', '90\n')
      return new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
      })
    })
    await h.run()
    expect(h.row().pauseDetail).toBe('turn-did-not-stop')
    return { h, workspace }
  }

  it('does not go back by itself after a turn that may have written on', async () => {
    const { h, workspace } = await runTurnThatDoesNotStop()
    workspace.write('app.txt', 'late\n')
    h.store.updateLoop('loop-1', {
      config: { ...h.row().config, caps: { maxActiveMinutes: 60, maxIterations: 3 } }
    })
    await h.service.resume('loop-1')
    await h.settled()

    expect(h.row()).toMatchObject({
      pauseReason: 'checkpoint-recovery',
      pauseDetail: expect.stringContaining('an iteration whose end is not known')
    })
    expect(h.recording.store.listRestores('loop-1')).toMatchObject([{ state: 'conflict' }])
    expect(workspace.read('score.txt')).toBe('90\n')
  })

  it('restores nothing under a turn that may still be running, until the loop is stopped', async () => {
    const { h, workspace } = await runTurnThatDoesNotStop()

    const restore = async () => {
      const { token, files } = await h.checkpoints.preview('loop-1', 2)
      return h.checkpoints.apply('loop-1', {
        checkpoint: 2,
        token,
        paths: files.map(({ path }) => path),
        includeNotOwned: true
      })
    }
    expect(await restore()).toMatchObject({
      state: 'conflict',
      reason: expect.stringContaining('still at work')
    })
    expect(workspace.read('score.txt')).toBe('90\n')

    await h.service.stop('loop-1', 'now')
    expect(await restore()).toMatchObject({ state: 'applied' })
  })

  it('forgets the step of a prompt the budget refused at the last moment', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n' })
    const h = createCheckpointHarness({
      workspace,
      paid: true,
      config: { caps: { maxIterations: 3 } },
      work: [() => workspace.write('score.txt', '70\n')]
    })
    h.userInputSince.mockImplementation(() => {
      const { config, iterationsCompleted } = h.row()
      if (iterationsCompleted === 0) {
        return false
      }
      h.store.updateLoop('loop-1', { config: { ...config, caps: { maxIterations: 1 } } })
      return true
    })
    await h.run()

    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-iterations' })
    expect(h.prompts).toHaveLength(1)
    expect(new LoopCheckpointStore(h.database).listSteps('loop-1', 0)).toHaveLength(1)
  })

  it('charges nothing for a prompt that failed before any of it was written', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n' })
    const h = createCheckpointHarness({ workspace, paid: true, work: [() => undefined] })
    const { openStep } = h.recording.store
    h.recording.store.openStep = () => {
      h.recording.store.openStep = openStep
      throw new Error('disk full')
    }
    await h.run()

    const [failed] = h.attempts.report(h.row()).attempts
    expect(failed).toMatchObject({ disposition: 'crashed', cost: { micros: 0 } })
  })
})
