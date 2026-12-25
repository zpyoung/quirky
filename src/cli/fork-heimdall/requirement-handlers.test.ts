import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HEIMDALL_CHANNELS } from '../../shared/fork-heimdall/api'
import { HEIMDALL_OBJECTIVE_REQUIREMENTS_RUNTIME_CAPABILITY } from '../../shared/fork-heimdall/capability'
import { REQUIREMENT_FIXTURE_REFERENCE } from '../../shared/fork-heimdall-objective/requirement-contract-fixtures'
import type { HandlerContext } from '../dispatch'
import { HEIMDALL_HANDLERS } from './handlers'
import { requirementCoverageLines } from './requirement-text-format'

const TARGET = { watcherId: 'watcher-1', connectionId: 'ssh:builder', pairingRevision: 7 }
const answers: Record<string, unknown> = {}
const callMock = vi.fn(async (method: string, _params?: unknown) => ({
  id: method,
  ok: true,
  result: answers[method]
}))
let directory: string

function context(flags: [string, string][]): HandlerContext {
  return {
    flags: new Map([['watcher-id', 'watcher-1'], ...flags]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test call only client.call; RuntimeClient's other members are unused.
    client: { call: callMock } as unknown as HandlerContext['client'],
    cwd: directory,
    json: false
  }
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'heimdall-requirements-'))
  callMock.mockClear()
  answers['status.get'] = { capabilities: [HEIMDALL_OBJECTIVE_REQUIREMENTS_RUNTIME_CAPABILITY] }
  answers[HEIMDALL_CHANNELS.fleet] = {
    entries: [{ target: TARGET, entry: { enrollment: { kind: 'objective' } } }]
  }
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
  process.exitCode = undefined
  vi.restoreAllMocks()
})

describe('quirky heimdall requirements', () => {
  it('sends a proposal file to the owner and says that approval is still needed', async () => {
    const request = {
      kind: 'edit',
      version: 1,
      baseRevision: 1,
      reason: 'The row count is not needed',
      edits: [{ op: 'remove', id: 'R3' }]
    }
    writeFileSync(join(directory, 'change.json'), JSON.stringify(request))
    answers[HEIMDALL_CHANNELS.proposeObjectiveRequirements] = {
      status: 'proposed',
      proposalId: 'proposal-1',
      changes: [{ kind: 'removed', requirementId: 'R3' }],
      reducedIds: ['R3']
    }
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await HEIMDALL_HANDLERS['heimdall propose-requirements'](context([['file', 'change.json']]))

    expect(callMock).toHaveBeenCalledWith(HEIMDALL_CHANNELS.proposeObjectiveRequirements, {
      target: TARGET,
      request
    })
    const printed = log.mock.calls.join('\n')
    expect(printed).toContain('nothing changes until it is approved')
    expect(printed).toContain('reduces approved scope: R3')
  })

  it('rejects a malformed proposal before it reaches the owner', async () => {
    writeFileSync(join(directory, 'change.json'), JSON.stringify({ kind: 'approve', version: 1 }))
    await expect(
      HEIMDALL_HANDLERS['heimdall propose-requirements'](context([['file', 'change.json']]))
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(callMock).not.toHaveBeenCalledWith(
      HEIMDALL_CHANNELS.proposeObjectiveRequirements,
      expect.anything()
    )
  })

  it('separates an older approval from the current one, and an unsupported host from both', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    answers[HEIMDALL_CHANNELS.objectiveRequirements] = {
      status: 'approved',
      references: {
        version: 1,
        objectiveId: 'watcher-1',
        approvalRevision: REQUIREMENT_FIXTURE_REFERENCE.approvalRevision,
        current: false,
        entries: []
      }
    }
    await HEIMDALL_HANDLERS['heimdall requirements'](context([['revision', '1']]))
    expect(log.mock.calls.at(-1)?.[0]).toContain('superseded by a later approval')

    answers[HEIMDALL_CHANNELS.objectiveRequirements] = { status: 'unsupported', references: null }
    await HEIMDALL_HANDLERS['heimdall requirements'](context([]))
    expect(log.mock.calls.at(-1)?.[0]).toContain('coverage is not checked')

    answers['status.get'] = { capabilities: [] }
    await expect(HEIMDALL_HANDLERS['heimdall requirements'](context([]))).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
  })

  it('names each uncovered requirement once, and says when its wording moved on', () => {
    expect(
      requirementCoverageLines({
        version: 1,
        mode: 'enforced',
        status: 'approved',
        approvedRevision: 2,
        planRevision: 1,
        sourceDigest: 'source-digest',
        sourceChanged: false,
        complete: false,
        uncoveredIds: ['R2', 'R5'],
        outdatedIds: ['R2'],
        requirements: [],
        pending: null
      })
    ).toEqual([
      'Requirements (enforced): approved revision 2; plan revision 1',
      'Planning coverage: INCOMPLETE, uncovered R2 (outdated), R5'
    ])
  })
})
