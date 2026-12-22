import type { Harness } from './bridge-host-test-harness'
import { clientFrame } from './bridge-host-test-fakes'
import type { BridgeHostMessage } from './bridge/bridge-envelope'

export function notify(bridge: Harness, name: string, fields: Record<string, unknown> = {}): void {
  bridge.host.receive(clientFrame({ type: 'notify', name, ...fields }))
}

export function request(
  bridge: Harness,
  id: string,
  method = 'status.get',
  fields: Record<string, unknown> = {}
): void {
  bridge.host.receive(clientFrame({ type: 'request', id, method, ...fields }))
}

/** Every frame the host posted apart from the session handshake. */
export function framesAfterInit(bridge: Harness): BridgeHostMessage[] {
  return bridge.frames().filter((frame) => frame.type !== 'init')
}

export function initOf(bridge: Harness): Extract<BridgeHostMessage, { type: 'init' }> {
  const frame = bridge.last()
  if (frame.type !== 'init') {
    throw new Error(`expected an init frame, got ${frame.type}`)
  }
  return frame
}
