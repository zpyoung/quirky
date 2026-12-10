export const SSH_BROWSER_NETWORK_RELAY_FILE = 'ssh-browser-network-relay.cjs'
export const SSH_BROWSER_NETWORK_RELAY_READY = 'QUIRKY_SSH_BROWSER_NETWORK_RELAY_READY\n'

// Both directions share one SSH channel, so account for queued bytes across streams.
export const SSH_BROWSER_NETWORK_RELAY_FLOW_CONTROL = {
  streamWindowBytes: 2 * 1024 * 1024,
  connectionWindow: { toClientBytes: 4 * 1024 * 1024, toSessionBytes: 4 * 1024 * 1024 }
}

export const SSH_BROWSER_NETWORK_RELAY_WRITER_LIMITS = {
  maxQueuedBytes: 8 * 1024 * 1024,
  maxQueuedFrames: 65_536
}
