// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { duplicatePreview } from '../../plugins/issues/src/ui/duplicate-preview.js'

const title = 'Pin a change so it stays at the top of the digest'
const match = {
  issue: {
    id: 'WRK2-6',
    title: 'Pin a digest item so it stays on top',
    status: 'done',
    kind: 'task'
  },
  possibleRegression: true
}

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

it('keeps completed matches readable and opens the original in its project', async () => {
  vi.useFakeTimers()
  const open = vi.fn()
  const preview = duplicatePreview({
    call: async () => ({ matches: [match] }),
    candidate: () => ({ projectKey: 'project:digest', title }),
    open
  })
  document.body.append(preview.node)
  preview.refresh()
  await vi.advanceTimersByTimeAsync(250)
  expect(preview.node.textContent).toContain('Possible duplicates')
  expect(preview.node.textContent).toContain('done')
  preview.node.querySelector('button')!.click()
  expect(open).toHaveBeenCalledWith('project:digest', 'WRK2-6')
})

it('ignores late matches after changing projects or clearing the title', async () => {
  vi.useFakeTimers()
  let resolve!: (value: { matches: (typeof match)[] }) => void
  const response = new Promise<{ matches: (typeof match)[] }>((done) => {
    resolve = done
  })
  let candidate = { projectKey: 'project:digest', title }
  const call = vi.fn().mockReturnValueOnce(response).mockResolvedValue({ matches: [] })
  const preview = duplicatePreview({ call, candidate: () => candidate, open: vi.fn() })
  document.body.append(preview.node)
  preview.refresh()
  await vi.advanceTimersByTimeAsync(250)
  candidate = { ...candidate, projectKey: 'folder:other' }
  preview.refresh()
  await vi.advanceTimersByTimeAsync(250)
  resolve({ matches: [match] })
  await response
  expect(preview.node.textContent).toBe('')
  candidate = { ...candidate, title: '' }
  preview.refresh()
  await vi.advanceTimersByTimeAsync(250)
  expect(call).toHaveBeenCalledTimes(2)
  expect(preview.node.textContent).toBe('')
})

it('reports a failed check without replacing the draft or adding a blocking action', async () => {
  vi.useFakeTimers()
  const preview = duplicatePreview({
    call: async () => {
      throw new Error('host unavailable')
    },
    candidate: () => ({ projectKey: 'folder:digest', title }),
    open: vi.fn()
  })
  document.body.append(preview.node)
  preview.refresh()
  await vi.advanceTimersByTimeAsync(250)
  expect(preview.node.textContent).toBe('Could not check for duplicates.')
  expect(preview.node.querySelector('button')).toBeNull()
})
