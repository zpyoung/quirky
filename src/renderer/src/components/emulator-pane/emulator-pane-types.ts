export type SimulatorDeviceRow = {
  name: string
  backend?: 'ios' | 'android'
  udid: string
  state: string
  runtime?: string
  isAvailable?: boolean
  lastUsedAt?: string
  availabilityError?: string
  osVersion?: string
  apiLevel?: string
}

export type EmulatorStreamInfo = {
  deviceUdid?: string
  device?: string
  displayName?: string
  streamUrl?: string
  url?: string
  wsUrl?: string
  state?: string
}

export type EmulatorPaneSession = {
  attached: boolean
  info?: EmulatorStreamInfo
}

export function deviceLabel(
  device: SimulatorDeviceRow | EmulatorStreamInfo | string | undefined
): string {
  if (!device) {
    return 'Mobile Emulator'
  }
  if (typeof device === 'string') {
    return device.length > 20 && device.includes('-') ? 'Mobile Emulator' : device
  }
  if ('displayName' in device && device.displayName) {
    return device.displayName
  }
  if ('name' in device && device.name) {
    return device.name
  }
  if ('device' in device && device.device && !device.device.includes('-')) {
    return device.device
  }
  return 'Mobile Emulator'
}

/** Resolve the MJPEG endpoint serve-sim exposes for the live phone preview. */
export function simulatorPreviewStreamUrl(info?: EmulatorStreamInfo): string | undefined {
  if (!info) {
    return undefined
  }
  if (info.streamUrl) {
    return info.streamUrl
  }
  if (info.url) {
    const base = info.url.replace(/\/$/, '')
    return `${base}/stream.mjpeg`
  }
  return undefined
}
