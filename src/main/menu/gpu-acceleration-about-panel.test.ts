import { describe, expect, it } from 'vitest'
import {
  createGpuAccelerationAboutPanelOptions,
  describeGpuAcceleration
} from './gpu-acceleration-about-panel'

describe('GPU acceleration About panel', () => {
  it.each([
    ['enabled', 'Enabled'],
    ['disabled_off', 'Disabled'],
    ['disabled_software', 'Software rendering'],
    ['unavailable_software', 'Software rendering'],
    ['unavailable', 'Unavailable'],
    ['undefined', 'Status unavailable']
  ])('describes Chromium compositing status %s', (gpu_compositing, expected) => {
    expect(describeGpuAcceleration({ gpu_compositing })).toBe(expected)
  })

  it('reports status as unavailable until Chromium publishes GPU information', () => {
    expect(describeGpuAcceleration(null)).toBe('Status unavailable')
  })

  it('uses the Linux-visible copyright field', () => {
    expect(
      createGpuAccelerationAboutPanelOptions({
        appName: 'Quirky',
        appVersion: '1.2.3',
        platform: 'linux',
        gpuFeatureStatus: { gpu_compositing: 'enabled' }
      })
    ).toEqual({
      applicationName: 'Quirky',
      applicationVersion: '1.2.3',
      copyright: 'GPU acceleration: Enabled'
    })
  })

  it('uses credits on darwin', () => {
    expect(
      createGpuAccelerationAboutPanelOptions({
        appName: 'Quirky',
        appVersion: '1.2.3',
        platform: 'darwin',
        gpuFeatureStatus: null
      })
    ).toEqual({
      applicationName: 'Quirky',
      applicationVersion: '1.2.3',
      credits: 'GPU acceleration: Status unavailable'
    })
  })
})
