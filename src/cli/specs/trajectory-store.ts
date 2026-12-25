import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const TRAJECTORY_STORE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['trajectory-store', 'status'],
    summary: 'Show whether this host has a trajectory store and what it was seen to support',
    usage: 'quirky trajectory-store status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The store is off until you enable it. Quirky sends no chats to it.',
      'This returns the last known state at once. Use `trajectory-store check` to test the store again.'
    ],
    examples: ['quirky trajectory-store status --json']
  },
  {
    path: ['trajectory-store', 'check'],
    summary: 'Test the trajectory store again and wait for the result',
    usage: 'quirky trajectory-store check [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Starts the store when it is enabled, has a program and does not run.'],
    examples: ['quirky trajectory-store check']
  },
  {
    path: ['trajectory-store', 'enable'],
    summary: 'Connect this host to a TrajectDB you installed',
    usage:
      'quirky trajectory-store enable (--port <port> [--program <path>] [--data-folder <path>] | --memory) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'port', 'program', 'data-folder', 'memory'],
    notes: [
      'With --program, Quirky starts and stops the server. Without it, Quirky connects to one you run on that port and never stops it.',
      'Quirky writes the key file `api-keys` in the data folder. Start your own server with that file.',
      'Use --memory for work without a server. It keeps synthetic events until Quirky quits.',
      'Run this on the host itself. It is refused from paired devices and from agents.'
    ],
    examples: [
      'quirky trajectory-store enable --port 27318 --program /opt/trajectdb/trajectdb',
      'quirky trajectory-store enable --memory'
    ]
  },
  {
    path: ['trajectory-store', 'disable'],
    summary: 'Disconnect the trajectory store and stop the server Quirky started',
    usage: 'quirky trajectory-store disable [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['The data folder stays. Chats and their journals are not touched.'],
    examples: ['quirky trajectory-store disable']
  }
]
