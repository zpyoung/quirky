import { describe, expect, it } from 'vitest'
import type { SshConnectionStatus } from '../../../src/shared/ssh-types'
import { deriveWorkspaceSshGate, workspaceSshStatusLabel } from './workspace-ssh-gate'
import {
  detectedAgentIdsSchema,
  repoBaseRefSearchSchema,
  repoSetupHooksSchema,
  repoSparsePresetListSchema,
  repoSparsePresetSaveSchema,
  sshConnectionStateSchema
} from './workspace-source-reply-schema'
import { reads, refuses } from './reply-schema-parse.test-fixture'
import { SSH_CONNECTION_STATUS } from '../transport/ssh-connection-status-arms'

const connected = {
  targetId: 'ssh-1',
  status: 'connected',
  error: null,
  reconnectAttempt: 0
}
const readState = (state: unknown) => reads(sshConnectionStateSchema, { state })

describe('the SSH connection record', () => {
  it('reads the recorded connected state whole', () => {
    expect(readState(connected)).toMatchObject(connected)
  })

  it('keeps the connectionGeneration the file-mutation owner check reads', () => {
    expect(readState({ ...connected, connectionGeneration: 3 })).toMatchObject({
      connectionGeneration: 3
    })
  })

  it('forwards members no consumer in this domain declares', () => {
    const extra = { providerEpoch: 'epoch-1', remotePlatform: 'linux' }
    expect(readState({ ...connected, ...extra })).toMatchObject(extra)
  })

  it('keeps the record when its managed-server note is malformed', () => {
    const data = readState({ ...connected, managedServer: { serving: { detail: 7 } } })
    expect(data).toMatchObject({ status: 'connected' })
    expect(data?.managedServer?.serving?.detail).toBeUndefined()
  })

  it('answers undefined for a payload with no state member', () => {
    expect(reads(sshConnectionStateSchema, {})).toBeUndefined()
  })

  it('keeps an explicit null state, which the drawer falls back from', () => {
    expect(readState(null)).toBeNull()
  })
})

describe('status is an open enum that degrades to disconnected', () => {
  it('takes every arm the host declares, so nothing it sends today degrades', () => {
    for (const status of SSH_CONNECTION_STATUS) {
      expect(readState({ ...connected, status })).toMatchObject({ status })
    }
  })

  it('degrades an arm it has never heard of, keeping the record and the Connect affordance', () => {
    expect(readState({ ...connected, status: 'handshaking-v2' })).toMatchObject({
      targetId: 'ssh-1',
      status: 'disconnected'
    })
  })

  it('never degrades a newer arm to connected', () => {
    expect(readState({ ...connected, status: 'whatever' })?.status).not.toBe('connected')
  })

  it('stays fatal for a non-string status, which is the wrong type and not a newer arm', () => {
    expect(readState({ ...connected, status: 7 })).toBeUndefined()
  })
})

// The degrade is only allowed because no reader can tell it from the string a newer host sent.
describe('the degrade is inert at the gate that reads status', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: models the status arm a newer host sends, which is precisely what SshConnectionStatus cannot express: the union names every arm this build knows, so the value under test has to enter as one the compiler would reject.
  const newerArm = 'handshaking-v2' as SshConnectionStatus

  it('labels a newer arm and the degraded value identically', () => {
    expect(workspaceSshStatusLabel('disconnected')).toBe('Disconnected')
    expect(workspaceSshStatusLabel(newerArm)).toBe(workspaceSshStatusLabel('disconnected'))
  })

  it('gates a newer arm and the degraded value identically', () => {
    const gateArgs = { connectionId: 'ssh-1', connecting: false }
    const sent = { ...connected, status: newerArm, error: null }
    const asMainSawIt = deriveWorkspaceSshGate({ ...gateArgs, state: sent })
    const afterDegrade = deriveWorkspaceSshGate({ ...gateArgs, state: readState(sent) ?? null })
    expect(afterDegrade.requiresConnection).toBe(asMainSawIt.requiresConnection)
    expect(afterDegrade.connectInProgress).toBe(asMainSawIt.connectInProgress)
    expect(afterDegrade.error).toBe(asMainSawIt.error)
    expect(workspaceSshStatusLabel(afterDegrade.status)).toBe(
      workspaceSshStatusLabel(asMainSawIt.status)
    )
  })
})

describe('error is a tri-state the drawer renders', () => {
  it('keeps an explicit null', () => {
    expect(readState(connected)?.error).toBeNull()
  })

  it('keeps the host message', () => {
    const failed = { ...connected, status: 'error', error: 'auth failed' }
    expect(readState(failed)).toMatchObject({ error: 'auth failed' })
  })

  it('keeps a record that omits error, because no reader needs it', () => {
    const state = { targetId: 'ssh-1', status: 'auth-failed', reconnectAttempt: 0 }
    expect(readState(state)).toMatchObject({ status: 'auth-failed' })
  })
})

// A dropped record falls back to 'connected' on the connect path, so requiring a member nothing
// reads would turn a partial reply into a connected drawer.
describe('a partial record survives with the status it came with', () => {
  const partial = { targetId: 'ssh-1', status: 'auth-failed', error: 'bad key' }

  it('keeps a record that omits reconnectAttempt, which nothing reads', () => {
    expect(readState(partial)).toMatchObject(partial)
  })

  it('never lets a partial record reach the gate as connected', () => {
    const gate = deriveWorkspaceSshGate({
      connectionId: 'ssh-1',
      connecting: false,
      state: readState(partial) ?? null
    })
    expect(gate.status).toBe('auth-failed')
    expect(gate.requiresConnection).toBe(true)
  })

  it('still drops the record for a member the gate does read', () => {
    expect(readState({ status: 'connected', error: null, reconnectAttempt: 0 })).toBeUndefined()
  })
})

describe('a sparse preset requires what the drawer sorts and joins', () => {
  const preset = { id: 'p1', name: 'docs', directories: ['docs'] }
  const { name: _name, ...noName } = preset
  const { directories: _directories, ...noDirectories } = preset

  it('reads the recorded preset whole', () => {
    expect(reads(repoSparsePresetListSchema, { presets: [preset] })).toMatchObject([preset])
  })

  it.each([
    ['drops a preset with no name, which the list sorts with localeCompare', [preset, noName]],
    ['drops a preset with no directories, which the picker joins', [preset, noDirectories]],
    ['drops a non-string directory and keeps the preset', [{ ...preset, directories: ['docs', 7] }]]
  ])('%s', (_title, presets) => {
    expect(reads(repoSparsePresetListSchema, { presets })).toEqual([preset])
  })
})

describe('detected agent ids', () => {
  it('reads the recorded probe answers', () => {
    expect(reads(detectedAgentIdsSchema, ['codex', 'claude'])).toEqual(['codex', 'claude'])
  })

  it('drops a non-string id, which no agent comparison could have matched', () => {
    expect(reads(detectedAgentIdsSchema, ['codex', 7])).toEqual(['codex'])
  })

  it('names a payload the drawer would have built a Set from', () => {
    expect(refuses(detectedAgentIdsSchema, 7)).toBe(true)
    expect(refuses(detectedAgentIdsSchema, { agents: [] })).toBe(true)
  })
})

describe('the quirky.yaml hooks require nothing', () => {
  it('reads the recorded reply for a repo with no setup script and no source', () => {
    expect(refuses(repoSetupHooksSchema, { hooks: { scripts: {} } })).toBe(false)
  })

  it('reads the recorded reply with an explicit null setupTrust', () => {
    const reply = {
      hooks: { scripts: { setup: 'pnpm install' } },
      source: 'repo',
      setupRunPolicy: 'ask',
      setupTrust: null
    }
    expect(reads(repoSetupHooksSchema, reply)).toMatchObject({ setupTrust: null })
  })

  it('keeps a setupRunPolicy this build has never heard of on the skip arm', () => {
    const reply = { setupRunPolicy: 'prompt-twice' }
    expect(reads(repoSetupHooksSchema, reply)).toMatchObject(reply)
  })

  it('keeps the untrimmed setup script the recorded reply carries', () => {
    const reply = { hooks: { scripts: { setup: '  pnpm i  ' } } }
    expect(reads(repoSetupHooksSchema, reply)).toMatchObject(reply)
  })
})

describe('sparse presets', () => {
  it('drops a preset with no id, which the picker could not select', () => {
    expect(reads(repoSparsePresetListSchema, { presets: [{ name: 'docs' }] })).toEqual([])
  })

  it('keeps the save path that answers no preset at all', () => {
    expect(reads(repoSparsePresetSaveSchema, {})).toBeUndefined()
  })
})

describe('base-ref search requires neither member', () => {
  it('reads both recorded shapes', () => {
    const refDetails = [{ refName: 'origin/main', localBranchName: 'main' }]
    expect(refuses(repoBaseRefSearchSchema, { refs: ['main'] })).toBe(false)
    expect(refuses(repoBaseRefSearchSchema, { refDetails })).toBe(false)
  })

  it('drops a non-string ref rather than rendering it as a branch row', () => {
    expect(reads(repoBaseRefSearchSchema, { refs: ['main', 7] })).toMatchObject({
      refs: ['main']
    })
  })
})
