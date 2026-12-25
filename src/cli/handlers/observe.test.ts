import { afterEach, expect, it, vi } from 'vitest'
import { PI_BOLT_AGENT_ID } from '../../shared/plugins/pi-bolt-agent-id'
import { parseArgs } from '../args'
import { COMMAND_SPECS } from '../specs'
import { OBSERVE_HANDLERS } from './observe'

const SCOPE = {
  project: 'project:alpha',
  agent: PI_BOLT_AGENT_ID,
  state: 'observing',
  limits: { maxAgeDays: 7, maxBytes: 1024 * 1024 },
  workspaces: null,
  branches: ['main', 'release'],
  holdouts: [],
  exportTo: [],
  collections: [],
  stored: null,
  deletions: [
    {
      id: 'purge-1',
      status: 'pending',
      requestedAt: '2026-12-24T12:00:00.000Z',
      stores: [{ id: 'fake.exporter', acknowledgedAt: null, attempts: 2, lastFailure: 'offline' }]
    }
  ]
}

async function run(line: string[], result: unknown = SCOPE) {
  const { commandPath, flags } = parseArgs(line, undefined, COMMAND_SPECS)
  const call = vi.fn(async (method: string, _params?: unknown) => ({
    result:
      method === 'project.list' ? { projects: [{ id: 'alpha', displayName: 'My App' }] } : result
  }))
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  const done = OBSERVE_HANDLERS[commandPath.join(' ')]!({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only call client.call.
    client: { call } as never,
    cwd: '/tmp',
    flags,
    json: false
  })
  return { call, output, done }
}

afterEach(() => vi.restoreAllMocks())

it('enables a project by name with every repeated flag, and prints a deletion that is waiting', async () => {
  const { call, output, done } = await run(
    'observe enable --branch main --branch release --max-days 7 --max-mb 1 --project'
      .split(' ')
      .concat('my app')
  )
  await done

  expect(call).toHaveBeenLastCalledWith('traceObservation.enable', {
    project: 'project:alpha',
    agent: PI_BOLT_AGENT_ID,
    branches: ['main', 'release'],
    holdouts: [],
    exportTo: [],
    maxAgeDays: 7,
    maxBytes: 1024 * 1024
  })
  expect(output.mock.calls.join('\n')).toContain('project:alpha  pi-bolt  observing')
  expect(output.mock.calls.join('\n')).toContain('fake.exporter  waiting (offline, 2 attempts)')
})

it('erases nothing without --yes', async () => {
  const { call, done } = await run(['observe', 'erase', '--project', 'folder:notes'])

  await expect(done).rejects.toMatchObject({ code: 'needs_confirmation' })
  expect(call).not.toHaveBeenCalled()
})

it('shows what an export still owes, what was lost, and bytes that outlive an erase', async () => {
  const copy = { store: 'trajectdb', waiting: 3, delivered: 40, refused: 1, unsent: 2 }
  const { output, done } = await run(['observe', 'stop', '--project', 'project:alpha'], {
    ...SCOPE,
    lost: { refused: 0, removed: 5, missing: 7 },
    exports: [{ ...copy, lastFailure: 'busy', retryAt: '2026-12-24T12:05:00.000Z' }],
    deletions: [
      {
        ...SCOPE.deletions[0],
        stores: [
          { id: 'trajectdb', acknowledgedAt: '2026-12-24T12:01:00.000Z', keepsDeletedBytes: true }
        ]
      }
    ]
  })
  await done

  const printed = output.mock.calls.join('\n')
  expect(printed).toContain('lost        5 past the limits, 7 never arrived')
  expect(printed).toContain(
    'trajectdb: 40 events sent, 3 waiting; busy, next try 2026-12-24T12:05:00.000Z'
  )
  expect(printed).toContain('missing there: 1 spans refused by it, 2 events never sent')
  expect(printed).toContain('its files keep the deleted bytes')
})
