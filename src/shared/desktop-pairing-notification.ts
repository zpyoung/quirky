import type { DeviceScope } from './runtime-session-contracts'

export type DesktopPairingConnectionSource = 'loopback' | 'private' | 'tailnet' | 'public'

export type DesktopPairingNotification =
  | {
      kind: 'cli-offer-created'
      deviceId: string
      scope: DeviceScope
      createdAt: number
    }
  | {
      kind: 'device-paired'
      deviceId: string
      deviceName: string
      scope: DeviceScope
      source: DesktopPairingConnectionSource
      pairedAt: number
    }
