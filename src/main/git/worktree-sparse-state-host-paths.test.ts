import { vi } from 'vitest'

const { readFileMock, statMock } = vi.hoisted(() => ({
  readFileMock: vi.fn(),
  statMock: vi.fn()
}))

vi.mock('node:fs/promises', () => ({ readFile: readFileMock, stat: statMock }))
