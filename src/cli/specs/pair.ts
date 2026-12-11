import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const PAIR_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['pair'],
    summary:
      'Pair a phone or another Quirky with the Quirky already running here, without restarting it',
    usage:
      'quirky pair [--mobile] [--address <host>] [--grant-desktop-control] [--rotate] [--ttl <duration>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'mobile', 'address', 'grant-desktop-control', 'rotate', 'ttl'],
    notes: [
      'Asks the Quirky running for this profile (desktop app, `quirky serve`, or its service) for a pairing offer without restarting the app or service.',
      'Without --mobile it prints an access link for another Quirky (Settings → Remote Quirky Servers → Add Server). --mobile prints a QR code and link for Quirky Mobile.',
      '--address is the endpoint the client should dial; it does not change what Quirky listens on. Without it Quirky uses its existing bind address, or chooses a LAN address for an all-interfaces listener.',
      'On a loopback listener, only same-computer links are available. For another device, first enable LAN pairing in desktop Settings or configure the server bind explicitly.',
      'An unused offer is reused until --rotate replaces it. Clients that already paired keep their access.',
      'An unused offer expires after 10 minutes (--mobile) or 1 hour. --ttl sets another lifetime from 1m to 30d, for a headless host you pair later; hosts older than this CLI refuse --ttl.',
      'A client that signs in but never swaps the code for its own credential (Quirky from before single-use pairing) loses access 10 minutes after its first sign-in, and must update and pair again.',
      "--grant-desktop-control lets the paired Quirky drive this machine's desktop (quirky computer). It applies only to an access link, not to a phone.",
      'Only this machine’s own user can run it: paired clients and phones cannot create pairing offers.'
    ],
    examples: [
      'quirky pair',
      'quirky pair --address 127.0.0.1 --ttl 2h',
      '# When the host already listens on its Tailscale address:',
      'quirky pair --mobile --address 100.64.1.20'
    ]
  }
]
