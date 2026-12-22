import { describe, expect, it } from 'vitest'
import { getProcessMemoryMetric } from './process-memory-metric'

describe('process memory metric', () => {
  it('declares RSS for Unix process sweeps', () => {
    expect(getProcessMemoryMetric()).toBe('rss')
  })
})
