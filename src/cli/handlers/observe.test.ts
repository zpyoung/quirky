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

async function run(line: string[]) {
  const { commandPath, flags } = parseArgs(line, undefined, COMMAND_SPECS)
  const call = vi.fn(async (method: string, _params?: unknown) => ({
    result:
      method === 'project.list' ? { projects: [{ id: 'alpha', displayName: 'My App' }] } : SCOPE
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
