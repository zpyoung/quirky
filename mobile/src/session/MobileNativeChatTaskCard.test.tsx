import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  NativeChatTaskCard,
  NativeChatTaskRoster,
  NativeChatTaskRow
} from '../../../src/shared/native-chat-task-roster'
import { MobileNativeChatTaskCard } from './MobileNativeChatSubagentGroup'
import {
  MobileNativeChatTaskSelectContext,
  mobileNativeChatTaskOpening
} from './mobile-native-chat-task-select'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  Bot: 'Bot',
  ChevronRight: 'ChevronRight',
  CircleAlert: 'CircleAlert'
}))
vi.mock('../hooks/use-now', () => ({ useNow: () => 0 }))

const command: NativeChatTaskRow = {
  id: 'task-s',
  kind: 'task',
  label: 'npm test',
  state: 'needs-you'
}
const waitingAgent: NativeChatTaskRow = {
  id: 'agent-3',
  kind: 'agent',
  label: 'T3',
  state: 'needs-you',
  promptId: 'approval-3'
}
const finished: NativeChatTaskRow = { id: 'task-d', kind: 'task', label: 'lint', state: 'done' }

describe('selecting a task on its card (SC-12)', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  function mount(select: (task: NativeChatTaskRow) => void): ReactTestRenderer {
    const tasks = [command, waitingAgent, finished]
    const roster: NativeChatTaskRoster = {
      tasks: new Map(tasks.map((task) => [task.id, task])),
      cards: new Map(),
      order: tasks.map((task) => task.id),
      spawnCallIds: new Set()
    }
    const card: NativeChatTaskCard = {
      key: 'card-1',
      turnKey: 'turn-1',
      taskIds: tasks.map((task) => task.id)
    }
    const mounted = create(createElement('View'))
    renderer = mounted
    act(() =>
      mounted.update(
        createElement(
          MobileNativeChatTaskSelectContext.Provider,
          { value: select },
          createElement(MobileNativeChatTaskCard, { card, roster, folded: false })
        )
      )
    )
    return mounted
  }

  function rows(mounted: ReactTestRenderer): ReactTestInstance[] {
    return mounted.root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.testID === 'task-card-select'
    )
  }

  it('selects a running background task and a subagent waiting on a prompt, each by its row', () => {
    const select = vi.fn()
    const mounted = mount(select)
    const pressable = rows(mounted)
    expect(
      pressable.map((row) => [row.props.accessibilityRole, row.props.accessibilityLabel])
    ).toEqual([
      ['button', expect.stringMatching(/^npm test, /)],
      ['button', expect.stringMatching(/^T3, /)]
    ])
    act(() => pressable[0]?.props.onPress())
    act(() => pressable[1]?.props.onPress())
    expect(select.mock.calls).toEqual([[command], [waitingAgent]])
  })

  it('offers nothing to press on a settled task with no prompt', () => {
    const mounted = mount(vi.fn())
    expect(rows(mounted).map((row) => row.props.accessibilityLabel)).not.toContainEqual(
      expect.stringMatching(/^lint, /)
    )
  })
})

describe('a task card once every task settles (SC-12)', () => {
  it('keeps each task row with its final state until the reader folds it', () => {
    const done = [finished, { ...command, state: 'done' as const }]
    const roster: NativeChatTaskRoster = {
      tasks: new Map(done.map((task) => [task.id, task])),
      cards: new Map(),
      order: done.map((task) => task.id),
      spawnCallIds: new Set()
    }
    const card: NativeChatTaskCard = {
      key: 'card-1',
      turnKey: 'turn-1',
      taskIds: done.map((task) => task.id)
    }
    const entries = (folded: boolean) => {
      let mounted = create(createElement('View'))
      act(() => {
        mounted = create(createElement(MobileNativeChatTaskCard, { card, roster, folded }))
      })
      const found = mounted.root.findAll(
        (node) => String(node.type) === 'View' && node.props.testID === 'task-card-entry'
      ).length
      act(() => mounted.unmount())
      return found
    }
    expect(entries(false)).toBe(2)
    expect(entries(true)).toBe(0)
  })
})

describe('mobileNativeChatTaskOpening', () => {
  it('opens a waiting background task with no prompt at its row, as desktop does', () => {
    expect(mobileNativeChatTaskOpening(command)).toEqual({ kind: 'detail', taskId: 'task-s' })
  })

  it('opens the prompt first, and nothing for a settled task', () => {
    expect(mobileNativeChatTaskOpening(waitingAgent)).toEqual({
      kind: 'prompt',
      promptId: 'approval-3'
    })
    expect(mobileNativeChatTaskOpening(finished)).toBeNull()
  })
})
