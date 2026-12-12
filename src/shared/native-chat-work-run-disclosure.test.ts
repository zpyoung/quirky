import { describe, expect, it } from 'vitest'
import {
  nativeChatWorkRunDisclosure,
  nativeChatWorkRunOverride,
  nativeChatWorkRunWorking,
  withNativeChatWorkRunOverride
} from './native-chat-work-run-disclosure'
import {
  nativeChatWorkRunTestVerdict,
  type NativeChatWorkRunStep
} from './native-chat-work-run-steps'

const command = (
  key: string,
  exitCode?: number
): Extract<NativeChatWorkRunStep, { kind: 'tool' }> => ({
  key,
  kind: 'tool',
  name: 'Bash',
  input: {},
  outcome: 'completed',
  ...(exitCode === undefined ? {} : { exitCode })
})

// SC-5: eight steps, the sixth exited 1
const sc5 = ['1', '2', '3', '4', '5'].map((key) => command(key))
sc5.push(command('6', 1), command('7'), command('8'))

describe('nativeChatWorkRunDisclosure', () => {
  it('folds a settled Compact run to its failure with the rest counted', () => {
    expect(
      nativeChatWorkRunDisclosure({
        steps: sc5,
        live: false,
        workDetail: 'compact',
        override: undefined
      })
    ).toEqual({ expanded: false, visible: ['6'], omitted: 7, current: [] })
  })

  it('opens every step in Detailed', () => {
    const view = nativeChatWorkRunDisclosure({
      steps: sc5,
      live: false,
      workDetail: 'detailed',
      override: undefined
    })
    expect(view.visible).toHaveLength(8)
  })

  it('keeps failures visible when the reader collapsed the run by hand', () => {
    const view = nativeChatWorkRunDisclosure({
      steps: sc5,
      live: false,
      workDetail: 'detailed',
      override: false
    })
    expect(view).toMatchObject({ expanded: false, visible: ['6'] })
  })

  it('shows a live run only its step in progress, never a finished one as current', () => {
    const thinking: NativeChatWorkRunStep = { key: 't', kind: 'thought', running: true }
    const live = (steps: NativeChatWorkRunStep[]) =>
      nativeChatWorkRunDisclosure({
        steps,
        live: true,
        workDetail: 'detailed',
        override: undefined
      })
    expect(live([command('1'), command('2'), thinking])).toMatchObject({
      visible: ['t'],
      current: ['t']
    })
    expect(live([command('1'), command('2')])).toMatchObject({ visible: [], current: [] })
  })

  it('keeps a long command in view while a parallel read that finished first closes the run', () => {
    const bash: NativeChatWorkRunStep = {
      key: 'bash',
      kind: 'tool',
      name: 'Bash',
      input: {},
      outcome: 'running'
    }
    const read: NativeChatWorkRunStep = {
      key: 'read',
      kind: 'tool',
      name: 'Read',
      input: {},
      outcome: 'completed'
    }
    const grep: NativeChatWorkRunStep = { ...bash, key: 'grep', name: 'Grep' }
    const view = (steps: NativeChatWorkRunStep[]) =>
      nativeChatWorkRunDisclosure({ steps, live: true, workDetail: 'compact', override: undefined })
    expect(view([bash, read])).toEqual({
      expanded: false,
      visible: ['bash'],
      omitted: 1,
      current: ['bash']
    })
    expect(view([bash, read, grep])).toMatchObject({
      visible: ['bash', 'grep'],
      current: ['bash', 'grep']
    })
  })
})

describe('a failed test verdict on a command that exited 0', () => {
  it('folds a settled Compact run to that step, as a nonzero exit would (SC-5)', () => {
    // `pytest || true` with one failed test: the host's verdict is failed, the exit code 0
    const pytest: NativeChatWorkRunStep = {
      ...command('pytest', 0),
      ...nativeChatWorkRunTestVerdict({ state: 'failed', failed: 1 })
    }
    expect(
      nativeChatWorkRunDisclosure({
        steps: [command('1'), pytest, command('2')],
        live: false,
        workDetail: 'compact',
        override: undefined
      })
    ).toEqual({ expanded: false, visible: ['pytest'], omitted: 2, current: [] })
  })
})

describe('nativeChatWorkRunWorking', () => {
  // the plan closes a run at narration, so a command still running there is not the trailing row
  it('keeps a run working while its command runs past narration, until the command settles', () => {
    const running: NativeChatWorkRunStep = { ...command('bash'), outcome: 'running' }
    const view = (steps: NativeChatWorkRunStep[], trailing: boolean) => {
      const disclosure = nativeChatWorkRunDisclosure({
        steps,
        live: true,
        workDetail: 'compact',
        override: undefined
      })
      return {
        visible: disclosure.visible,
        working: nativeChatWorkRunWorking({ live: true, trailing, disclosure })
      }
    }
    expect(view([command('1'), running], false)).toEqual({ visible: ['bash'], working: true })
    expect(view([command('1'), command('bash')], false)).toEqual({ visible: [], working: false })
    expect(view([command('1'), command('bash')], true)).toEqual({ visible: [], working: true })
  })

  it('never reads a settled turn as working', () => {
    const disclosure = nativeChatWorkRunDisclosure({
      steps: [{ ...command('bash'), outcome: 'running' }],
      live: false,
      workDetail: 'compact',
      override: undefined
    })
    expect(nativeChatWorkRunWorking({ live: false, trailing: true, disclosure })).toBe(false)
  })
})

describe('work run overrides', () => {
  it('follow the steps when an older page prepends members to the run', () => {
    const overrides = withNativeChatWorkRunOverride(new Map(), ['b', 'c'], true, 1)
    expect(nativeChatWorkRunOverride(overrides, ['a', 'b', 'c'])).toBe(true)
    expect(nativeChatWorkRunOverride(overrides, ['x'])).toBeUndefined()
  })

  it('let the most recent action win when two runs join', () => {
    let overrides = withNativeChatWorkRunOverride(new Map(), ['a'], true, 1)
    overrides = withNativeChatWorkRunOverride(overrides, ['b'], false, 2)
    expect(nativeChatWorkRunOverride(overrides, ['a', 'b'])).toBe(false)
  })
})
