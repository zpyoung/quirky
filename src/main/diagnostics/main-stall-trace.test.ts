import { expect, it } from 'vitest'
import { createMainStallSampler, type MainStallWindow } from './main-stall-trace'

it('backs off when idle and reports a late idle tick without counting the interval', () => {
  const windows: MainStallWindow[] = []
  const sampler = createMainStallSampler(0, 0, (window) => windows.push(window))
  let interval = 500
  for (let now = 500; now <= 30_000; now += interval) {
    interval = sampler.tick(now, 0)
  }
  expect(interval).toBe(2_000)
  expect(sampler.tick(32_300, 20)).toBe(500)
  for (let now = 32_800; now <= 60_300; now += 500) {
    sampler.tick(now, 20)
  }
  expect(windows).toEqual([
    {
      windowMs: 60_300,
      cpuMs: 20,
      maxGapMs: 300,
      maxGapCpuMs: 20,
      stalls: 1,
      stalledMs: 300,
      idleTickMaxCpuMs: 20
    }
  ])
})

it('reports short blocked work inside an idle interval but does not report scheduled sleep', () => {
  const windows: MainStallWindow[] = []
  const sampler = createMainStallSampler(0, 0, (window) => windows.push(window))
  for (let now = 500; now <= 30_000; now += 500) {
    sampler.tick(now, 0)
  }
  sampler.resume(3_600_000, 0)
  sampler.tick(3_600_500, 0)
  expect(windows).toEqual([])

  let interval = 500
  for (let now = 3_601_000; now <= 3_630_000; now += interval) {
    interval = sampler.tick(now, 0)
  }
  expect(interval).toBe(2_000)
  sampler.tick(3_632_000, 150)
  for (let now = 3_632_500; now <= 3_660_500; now += 500) {
    sampler.tick(now, 150)
  }
  expect(windows).toEqual([
    expect.objectContaining({ maxGapMs: 0, stalls: 0, idleTickMaxCpuMs: 150 })
  ])
})
