export type HelloMessage = {
  type: 'hello'
  version: number
  token: string
  clientId: string
  role: 'control' | 'stream'
  /** Stream framing the client can read. Daemons that predate it ignore it and stay on NDJSON. */
  streamFraming?: string
}

export type DaemonEndpointIdentity = {
  pid: number
  startedAtMs: number
  launchNonce: string
  /** Optional launch metadata. Absent from daemons that predate it; readers must fall back. */
  entryPath?: string
  appVersion?: string
  spawnerExecPath?: string
  providerRelay?: true
  providerRelayKeep?: true
  /** Retains the latest ACP prompt's response metadata when requested at spawn. */
  providerRelayAcp?: true
}

export type HelloResponse = {
  type: 'hello'
  ok: boolean
  error?: string
  daemonIdentity?: DaemonEndpointIdentity
  /** Echoed only when the daemon switches this stream socket to that framing after this line. */
  streamFraming?: string
  /** Advertised on the control connection: getSnapshot accepts `visibleProjection`. */
  visibleProjectionSnapshots?: true
  /** Advertised on control hello; not all sessions use a watch-capable native owner. */
  foregroundExitWatch?: true
  /** Control requests can ask for a typed provider settlement. */
  writeSettlementV1?: true
}
