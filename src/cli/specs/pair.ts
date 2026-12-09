import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const PAIR_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['pair'],
    summary:
      'Pair a phone or another Quirky with the Quirky already running here, without restarting it',
    usage:
      'quirky pair [--mobile] [--address <host>] [--grant-desktop-control] [--rotate] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'mobile', 'address', 'grant-desktop-control', 'rotate'],
    notes: [
      'Asks the Quirky running for this profile (desktop app, `quirky serve`, or its service) for a pairing offer. Nothing restarts and existing clients stay connected.',
      'Without --mobile it prints an access link for another Quirky (Settings → Remote Quirky Servers → Add Server). --mobile prints a QR code and link for Quirky Mobile.',
      '--address is the host or IP the client should dial, such as a Tailscale address. Without it Quirky picks this machine’s default LAN address.',
      'The first network pairing makes a loopback-only Quirky listen on every interface, as pairing from the desktop app does.',
      'An unused offer is reused until --rotate replaces it. Clients that already paired keep their access.',
      "--grant-desktop-control lets the paired Quirky drive this machine's desktop (quirky computer). It applies only to an access link, not to a phone.",
      'Only this machine’s own user can run it: paired clients and phones cannot create pairing offers.'
    ],
    examples: [
      'quirky pair --mobile',
      'quirky pair --mobile --address 100.64.1.20',
      'quirky pair --address 100.64.1.20',
      'quirky pair --mobile --rotate --json'
    ]
  }
]
