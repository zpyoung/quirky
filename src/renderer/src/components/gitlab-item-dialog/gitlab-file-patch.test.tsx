// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GitLabFilePatch } from './gitlab-file-patch'

const PATCH =
  '@@ -11,2 +11,2 @@\n const LIMIT = 3\n-for (;tries < LIMIT;) {\n+while (true) {\n\\ No newline at end of file'
let scrolledTo: (string | null)[] = []

beforeEach(() => {
  scrolledTo = []
  HTMLElement.prototype.scrollIntoView = function scrollIntoView() {
    scrolledTo.push(this.textContent)
  }
})
afterEach(cleanup)

const citing = (side: 'before' | 'after', line: number) => ({
  path: 'src/retry.ts',
  passages: [{ side, path: 'src/retry.ts', line, endLine: line }],
  onMissing: vi.fn()
})

it('brings the cited side of a patch on screen and keeps every line GitLab sent', () => {
  const before = citing('before', 12)
  const view = render(<GitLabFilePatch patch={PATCH} cited={before} />)
  expect(scrolledTo).toEqual(['-for (;tries < LIMIT;) {'])
  expect(screen.getByText('\\ No newline at end of file')).toBeTruthy()

  view.rerender(<GitLabFilePatch patch={PATCH} cited={citing('after', 12)} />)
  expect(scrolledTo).toEqual(['-for (;tries < LIMIT;) {', '+while (true) {'])
  expect(before.onMissing).not.toHaveBeenCalled()

  const elsewhere = citing('after', 90)
  view.rerender(<GitLabFilePatch patch={PATCH} cited={elsewhere} />)
  expect(elsewhere.onMissing).toHaveBeenCalledTimes(1)
  expect(scrolledTo).toHaveLength(2)
})
