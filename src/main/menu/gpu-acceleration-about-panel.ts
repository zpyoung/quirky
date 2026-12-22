export type GpuAccelerationAboutPanelOptions = {
  appName: string
  appVersion: string
  platform: NodeJS.Platform
  gpuFeatureStatus: Pick<Electron.GPUFeatureStatus, 'gpu_compositing'> | null
}

export function describeGpuAcceleration(
  gpuFeatureStatus: Pick<Electron.GPUFeatureStatus, 'gpu_compositing'> | null
): string {
  const compositing = gpuFeatureStatus?.gpu_compositing.trim().toLowerCase()
  if (!compositing || compositing === 'undefined') {
    return 'Status unavailable'
  }
  if (compositing === 'enabled') {
    return 'Enabled'
  }
  if (compositing.includes('software')) {
    return 'Software rendering'
  }
  if (compositing.startsWith('disabled')) {
    return 'Disabled'
  }
  if (compositing.startsWith('unavailable')) {
    return 'Unavailable'
  }
  return `Unknown (${compositing})`
}

export function createGpuAccelerationAboutPanelOptions({
  appName,
  appVersion,
  platform,
  gpuFeatureStatus
}: GpuAccelerationAboutPanelOptions): Electron.AboutPanelOptionsOptions {
  const status = `GPU acceleration: ${describeGpuAcceleration(gpuFeatureStatus)}`
  return {
    applicationName: appName,
    applicationVersion: appVersion,
    ...(platform === 'linux' ? { copyright: status } : { credits: status })
  }
}
