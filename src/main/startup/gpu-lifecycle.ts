import { app } from 'electron'
import { mainProcessState as state } from './main-process-state'
import { createGpuAccelerationAboutPanelOptions } from '../menu/gpu-acceleration-about-panel'

const UPSTREAM_CREDIT = 'Includes code from Orca by Lovecast Inc. (MIT)'

export function updateGpuAccelerationAboutPanel(): void {
  const options = createGpuAccelerationAboutPanelOptions({
    appName: app.name,
    appVersion: app.getVersion(),
    platform: process.platform,
    gpuFeatureStatus: state.gpuFeatureStatus
  })
  app.setAboutPanelOptions({
    ...options,
    credits: [options.credits, UPSTREAM_CREDIT].filter(Boolean).join('\n')
  })
}

export function registerGpuLifecycleHandlers(): void {
  app.on('gpu-info-update', () => {
    state.gpuFeatureStatus = app.getGPUFeatureStatus()
    if (app.isReady()) {
      updateGpuAccelerationAboutPanel()
    }
  })
}
