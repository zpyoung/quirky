/** What a connect publishes when the managed server doesn't serve the host; there is no fallback. */
import type { NodeDistMirrorAttempt } from '../../shared/node-dist-mirror'
import type { SshManagedServerStatus } from '../../shared/ssh-types'
import type { HostServerOnConnectResult } from './ssh-host-server-on-connect'
import {
  sshHostServerSetupRemedy,
  type SshHostServerSetupRemedy
} from '../../shared/ssh-host-server-setup-remedy'

type UnservedDecision = Extract<HostServerOnConnectResult, { route: 'unserved' }>

// Why `kind: 'relay'`: the published status keeps its shipped shape; it now means "not served".
export function unservedServerStatus(
  decision: UnservedDecision
): Extract<SshManagedServerStatus, { kind: 'relay' }> {
  return {
    kind: 'relay',
    reason: decision.reason,
    ...(decision.detail ? { detail: decision.detail } : {}),
    ...(decision.code ? { code: decision.code } : {}),
    ...(decision.terminals !== undefined ? { terminals: decision.terminals } : {}),
    ...(decision.terminalsElsewhere ? { terminalsElsewhere: true } : {}),
    ...(decision.canLeaveBehind ? { canLeaveBehind: true } : {}),
    ...(decision.held ? { held: true } : {}),
    ...(decision.contactLost ? { contactLost: true } : {}),
    ...(decision.nodeDownloadBlocked ? { nodeDownloadBlocked: decision.nodeDownloadBlocked } : {}),
    ...(decision.bridged ? { bridged: true } : {})
  }
}

const HELD_MOVE_MESSAGE =
  'Quirky paused moving this host’s projects to its Quirky server because it couldn’t confirm the server’s copy. Nothing is lost: the host keeps its projects and stays locked until the move finishes. Connect again to resume. If the server can’t come back, stop or forget it in Settings > Quirky on your SSH hosts.'

const NOEXEC_MESSAGE =
  'This host doesn’t allow running programs from ~/.quirky-remote, so Quirky can’t start its server there. This usually means the home folder is mounted with noexec. Ask the host’s administrator to allow running programs there, then connect again.'

const CONTACT_LOST_MESSAGE =
  'Quirky lost contact with this host while setting up its server. Nothing on the host was stopped. Connect again to continue.'

const NODE_DOWNLOAD_BLOCKED_MESSAGES: Record<NodeDistMirrorAttempt, string> = {
  unset:
    'Neither this computer nor this host could download Node.js, which Quirky’s server needs. Set a Node.js download mirror in Settings > Advanced > Network, or check the network on both machines, then connect again.',
  tried:
    'Neither this computer nor this host could download Node.js, including from the Node.js download mirror. Check the mirror in Settings > Advanced > Network, then connect again.',
  unsupported:
    'Neither this computer nor this host could download Node.js, which Quirky’s server needs. Check the network or proxy on both machines, then connect again.'
}

const SETUP_REMEDY_MESSAGES: Record<SshHostServerSetupRemedy, string> = {
  retry: 'Quirky couldn’t start its server on this host. Try connecting again.',
  'free-host-space':
    'This host doesn’t have enough free disk space for Quirky to keep a backup of its server data while starting it. Free up space on the host, then connect again.',
  'stop-unmanaged-runtime':
    'A Quirky server this app didn’t start still appears to be using this host’s Quirky data. Stop it on the host, then connect again. This host’s Details, in Settings > SSH Hosts, names its process.',
  'see-details':
    'Quirky couldn’t start its server on this host. The cause is in this host’s Details, in Settings > SSH Hosts.'
}

/** Untranslated twin of the renderer's status line, for logs and callers without the catalog. */
export function unservedHostServerMessage(decision: UnservedDecision): string {
  if (decision.held && (decision.reason === 'failed' || decision.reason === 'deferred')) {
    return HELD_MOVE_MESSAGE
  }
  switch (decision.reason) {
    case 'quirkyd_unavailable':
      return decision.detail === 'runtime_noexec'
        ? NOEXEC_MESSAGE
        : 'This SSH host isn’t supported by this version of Quirky. To keep using it, install an older version of Quirky.'
    case 'relay_terminals_live':
    case 'relay_terminals_unverifiable':
      return 'Terminals started by an older version of Quirky are still running on this host, and they don’t stop on their own. Close them in that version of Quirky or end them on the host, then reconnect.'
    case 'refused':
      return decision.detail ?? 'Quirky couldn’t set up its server on this host.'
    case 'source_changed':
      return 'This computer has projects or folders for this host that its Quirky server doesn’t have yet, often added by an older version of Quirky. Move them to this host’s Quirky server in SSH Hosts settings to continue.'
    case 'deferred':
    case 'failed':
      if (decision.contactLost) {
        return CONTACT_LOST_MESSAGE
      }
      return decision.nodeDownloadBlocked
        ? NODE_DOWNLOAD_BLOCKED_MESSAGES[decision.nodeDownloadBlocked.mirror]
        : SETUP_REMEDY_MESSAGES[sshHostServerSetupRemedy(decision.code)]
  }
}
