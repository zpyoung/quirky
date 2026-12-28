// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionOptionDescriptor } from '../../../../../shared/native-chat-session-options'
import { usePickerNotices } from './picker-notice'
import { loadPickerRouteShortcuts } from './route-shortcuts-storage'

const setOption = vi.fn(async () => true)
function settings(model: string, effort: string) {
  const snapshot = [
    choice('model', model, ['one', 'two']),
    choice('effort', effort, ['low', 'high'])
  ]
  return {
    surface: {
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      setOption: vi.fn(),
      invokeAction: vi.fn()
    },
    setOption
  }
}
function choice(id: string, currentValue: string, values: string[]): SessionOptionDescriptor {
  return {
    id,
    label: id,
    kind: {
      type: 'select',
      currentValue,
      choices: values.map((value) => ({ value, label: value }))
    },
    settable: true,
    valueSource: 'reported',
    transport: 'agent-session'
  }
}
afterEach(() => {
  cleanup()
  setOption.mockClear()
  window.localStorage.removeItem('quirky.chat.pickerRoutes.v1:picker-test')
})

it('applies effort when native chat replaces the option surface instead of notifying subscribers', async () => {
  const { result, rerender } = renderHook(
    (current) => usePickerNotices(current, 'picker-test', 'omp'),
    { initialProps: settings('one', 'low') }
  )
  await act(() => result.current.pickModel('two', 'high'))
  expect(setOption.mock.calls).toEqual([['model', 'two']])
  rerender(settings('two', 'low'))
  await act(async () => {
    rerender(settings('two', 'high'))
  })
  expect(setOption.mock.calls).toEqual([
    ['model', 'two'],
    ['effort', 'high']
  ])
  expect(loadPickerRouteShortcuts('picker-test').lastUsed).toEqual([
    { agent: 'omp', model: 'two', effort: 'high' }
  ])
  await act(() => result.current.pickEffort('low'))
  expect(loadPickerRouteShortcuts('picker-test').lastUsed).toEqual([
    { agent: 'omp', model: 'two', effort: 'low' }
  ])
})
