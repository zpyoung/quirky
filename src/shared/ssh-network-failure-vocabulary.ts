// Shared so the renderer can recognise the same dial failures after Electron IPC strips the error code.

/** Node dial errnos that a later attempt may get past; ENOTFOUND is left to each caller. */
export const SSH_TRANSIENT_ERRNO_CODES: ReadonlySet<string> = new Set([
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN'
])

/** ssh2's startup timer fires before the OS gives up on a host that drops packets. */
export const SSH2_STARTUP_TIMEOUT_MESSAGE = 'Timed out while waiting for SSH authentication'

export const SSH_DEFINITE_HOST_FAILURE_FRAGMENTS: readonly string[] = [
  'no route to host',
  'network is unreachable',
  'network is down',
  'host is down',
  'temporary failure in name resolution',
  'name or service not known',
  'nodename nor servname',
  'could not resolve hostname'
]

// The system-SSH transport reports network failures as OpenSSH prose, not errno codes.
export const SSH_NETWORK_LIKE_FAILURE_FRAGMENTS: readonly string[] = [
  ...SSH_DEFINITE_HOST_FAILURE_FRAGMENTS,
  'system ssh connection timed out',
  'timed out while waiting for handshake',
  'connection timed out',
  'operation timed out',
  'connection refused',
  'connection reset',
  'broken pipe',
  'kex_exchange_identification',
  // Pre-7.x OpenSSH wording for the same banner-exchange failure.
  'ssh_exchange_identification',
  'lost connection',
  // ssh2's wording when TCP connects but the socket closes before the server's banner, as it does
  // while a port forwarder or NAT still accepts connections for a host it can no longer reach.
  'connection lost before handshake',
  'remote end closed',
  // Deliberately not the bare 'connection closed by': OpenSSH prints "Connection closed by <ip> port 22"
  // for server-side rejections (MaxStartups, DenyUsers) too, and those must stay permanent.
  'connection closed by remote'
]
