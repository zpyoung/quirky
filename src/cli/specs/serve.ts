import type { CommandSpec } from '../args'
import { LOCAL_COMMAND_FLAGS } from '../args'

export const SERVE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['serve'],
    summary: 'Start an Quirky runtime server without opening a desktop window',
    usage:
      'quirky serve [--port <port>] [--bind <ip>] [--pairing-address <host>] [--allow-public | --refuse-public] [--require-e2ee-v2] [--mobile-pairing] [--no-pairing] [--grant-desktop-control] [--project-root <path>] [--recipe-json] [--supervise] [--force] [--reclaim-stale-lock [--data-root <dir>] [--yes]] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'port',
      'bind',
      'pairing-address',
      'allow-public',
      'refuse-public',
      'require-e2ee-v2',
      'mobile-pairing',
      'no-pairing',
      'grant-desktop-control',
      'project-root',
      'recipe-json',
      'supervise',
      'force',
      'reclaim-stale-lock',
      'data-root',
      'yes'
    ],
    notes: [
      'Runs in the foreground and prints the bound endpoint, advertised endpoint, and pairing status. Stop it with Ctrl+C.',
      'With --port, serve exits with an error when that port is already in use. Without it, serve uses 6778 and moves to another port when 6778 is taken.',
      '--bind controls the interface the runtime listens on; it accepts a literal IP such as 127.0.0.1, a Tailscale address, or 0.0.0.0. --mobile-pairing needs no --bind or --bind 0.0.0.0.',
      '--pairing-address changes only the client-advertised address; use a reachable LAN, Tailscale, SSH-forward, or reverse-proxy endpoint.',
      'Serve accepts clients from localhost, LAN (10/8, 172.16/12, 192.168/16, link-local, fc00::/7) and Tailscale (100.64/10, fd7a:115c:a1e0::/48) addresses. Public addresses are also accepted with --allow-public, when --pairing-address is a hostname or public IP, once a paired device has connected from one, or while devices paired before this check existed remain paired. Addresses inside a network prefix of one of this host interfaces (for example same-network global IPv6) count as LAN. --refuse-public refuses public addresses in every case and cannot be combined with --allow-public. The startup log states which applies.',
      'Clients sign in over E2EE v2 when both sides support it. Once a client has signed in with v2 using its own credential, this host refuses that device over the older framing, which has no replay protection. --require-e2ee-v2 refuses the older framing for every client, which cuts off clients and apps released before E2EE v2.',
      'Use --recipe-json with --project-root from VM recipes to print the recipe result JSON and leave the server running.',
      'Use --mobile-pairing to print a mobile-scoped pairing QR/link instead of the default runtime-environment pairing link. To pair later without restarting, run `quirky pair`.',
      'On a packaged macOS app serve runs Electron, which needs a desktop login; over SSH with nobody logged in, set QUIRKY_SERVE_RUNTIME=quirkyd to run the Node server instead (it has no in-app updater).',
      "A paired client cannot drive this machine's desktop (quirky computer) unless the offer was created with --grant-desktop-control.",
      'When the web client bundle is available, the server also prints a browser URL with the pairing data embedded.',
      'Exits with code 3, without starting anything, when another Quirky already serves this profile or cannot be shown to have stopped.',
      "--reclaim-stale-lock starts nothing. When a start refuses because this profile's lock may belong to a Quirky on another machine sharing this home (for example after a reboot, on a network home), it checks that the lock was written on a host with this name in an earlier boot, is at least 2 minutes old, and that nothing answers on this machine at its holder's endpoints. Those checks cannot rule out another machine with the same host name, so it then only prints what it found (exit 2); add --yes, once you are sure no other machine sharing this home runs Quirky for this profile, to clear it (exit 0). It exits 1 when a check fails and 4 when there is no lock. --data-root names the data root the refusal printed. --json prints the status (none, eligible, refused or reclaimed). Linux only.",
      'On macOS, after Quirky serve aborts at startup (it could not register with Launch Services), later runs from the same environment refuse for 30 minutes with exit code 78. Use --force to try anyway.',
      '--supervise is for service managers (launchd, systemd). Quirky serve then restarts the server itself with growing delays instead of exiting when it stops, waits while an update replaces the app, and waits while another Quirky serves this profile. On the quirkyd runtime (the default), a supervised server does not start without its terminal daemon, because terminals outside it would not survive a restart; that counts as a failure. After 6 failures in 15 minutes it gives up and exits with code 0 so the manager stops too, and later supervised runs refuse until a new build is installed or --force is passed. Not available on Windows yet.',
      'Experimental and off by default: set QUIRKY_TERMINAL_PROCESS_CEILING=<n> (64 or more) before the terminal host starts to have the OS cap how many processes each terminal may run (Linux, through a systemd user scope per terminal, which needs a user manager that outlives logout; Windows, through a job per terminal). `quirky serve` reports the ceiling as on or off, with the reason.',
      'Off by default: set QUIRKY_TERMINAL_MEMORY_MAX=<size> (256M or more) and QUIRKY_TERMINAL_MEMORY_SWAP_MAX=<size> (0 for no swap) before the terminal host starts to cap the memory and swap of each terminal on Linux, through the same per-terminal systemd user scope. A terminal over its limit has its largest process OOM-killed; the host and other terminals keep running. Sizes take K, M, G or T. A limit the host cannot enforce is skipped and logged in the terminal host log. No effect on macOS or Windows.',
      "Copies of a machine image share the server's pairing identity. Set QUIRKY_INSTANCE_ID to a value unique to each instance, or run `quirky serve reset-identity` on each copy."
    ],
    examples: [
      'quirky serve',
      'quirky serve --json',
      'quirky serve --project-root /workspace/repo --pairing-address wss://sandbox.example.com --recipe-json',
      'quirky serve --port 6778 --bind 100.64.1.20 --pairing-address 100.64.1.20',
      'quirky serve --pairing-address 100.64.1.20 --mobile-pairing',
      'quirky serve --reclaim-stale-lock'
    ]
  },
  {
    path: ['serve', 'restore', 'resume'],
    summary: 'Resume automatic terminal restores that this host paused',
    usage: 'quirky serve restore resume [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'After its terminal host stops unexpectedly, or while it is overloaded, Quirky keeps restored agent sessions asleep instead of starting them all at once. Each one resumes when you open it.',
      'This clears that pause so automatic restores start again, within the normal limits. It talks to the Quirky running on this machine and never starts a server.',
      'It also lists restores from an older Quirky client that this host refused, with the command that resumes each one.'
    ],
    examples: ['quirky serve restore resume', 'quirky serve restore resume --json']
  },
  {
    path: ['serve', 'reset-identity'],
    summary: "Give this machine's Quirky server a new pairing identity",
    usage: 'quirky serve reset-identity [--yes] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'yes'],
    notes: [
      'Replaces the pairing key and installation id and removes every paired device, so clients must pair again. Use it on each copy of a machine image that was made after Quirky had run, so the copies stop sharing one identity.',
      'Asks for confirmation in a terminal; pass --yes to skip it. Stop Quirky (the desktop app or `quirky serve`) for this profile first; the command refuses while it runs.',
      'To have each copy rotate on its own instead, start `quirky serve` with QUIRKY_INSTANCE_ID set to a value unique to that instance (for example the cloud-init instance id). When the value differs from the one recorded with the current identity, Quirky rotates it at startup. The first value seen is only recorded, and an unset variable never rotates anything.'
    ],
    examples: ['quirky serve reset-identity', 'quirky serve reset-identity --yes']
  },
  {
    path: ['serve', 'service', 'install'],
    summary: 'Run quirky serve as a per-user background service that restarts itself',
    usage:
      'quirky serve service install [--port <port>] [--bind <ip>] [--pairing-address <host>] [--allow-public | --refuse-public] [--require-e2ee-v2] [--command <path>] [--dry-run] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'port',
      'bind',
      'pairing-address',
      'allow-public',
      'refuse-public',
      'require-e2ee-v2',
      'command',
      'dry-run'
    ],
    notes: [
      'macOS writes a LaunchAgent; Linux writes a systemd user unit. Both run `quirky serve --supervise --no-pairing` for this profile, so the server restarts with growing delays and gives up after repeated failures instead of looping.',
      'The service never prints a pairing link to its log. Pair clients with `quirky pair` while it runs, or from the desktop app.',
      'On Linux the service stops at logout unless lingering is on (`loginctl enable-linger`); install reports it.',
      "Reinstalling replaces the unit and clears a previous give-up. --command defaults to the installed Quirky app's `quirky` command on PATH (`quirky-ide` on Linux) and must not be a launcher tied to one Quirky version. --dry-run prints the unit without installing it.",
      "Needs the Quirky app installed on this machine. The `quirky` command in an Quirky terminal on an SSH host belongs to that connection's server and cannot install a service.",
      'Not available on Windows yet.'
    ],
    examples: [
      'quirky serve service install',
      'quirky serve service install --port 6778 --bind 127.0.0.1 --dry-run'
    ]
  },
  {
    path: ['serve', 'service', 'status'],
    summary: "Show whether this profile's quirky serve service is running",
    usage: 'quirky serve service status [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Reports live, exited, or unverifiable (when the service manager cannot be asked), plus why the supervisor gave up if it did.'
    ],
    examples: ['quirky serve service status', 'quirky serve service status --json']
  },
  {
    path: ['serve', 'service', 'uninstall'],
    summary: "Stop and remove this profile's quirky serve service",
    usage: 'quirky serve service uninstall [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Stops the service and removes its unit file. The terminal daemon and its sessions keep running.'
    ],
    examples: ['quirky serve service uninstall']
  }
]
