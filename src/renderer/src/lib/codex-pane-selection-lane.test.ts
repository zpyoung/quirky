import { describe, expect, it } from 'vitest'
import { getCodexSelectionLaneKey } from '../../../shared/codex-selection-lane'
import {
  getCodexAccountSwitchLaneMatcher,
  isForeignMachineCodexPtyId,
  isLocalCodexSelectionLaneKey,
  resolveCodexPaneSelectionLane,
  resolveCodexPaneSelectionLaneKey
} from './codex-pane-selection-lane'

describe('resolveCodexPaneSelectionLaneKey', () => {
  it('keys an ordinary local pane to the host lane', () => {
    expect(resolveCodexPaneSelectionLaneKey('pty-1')).toBe('host')
  })

  it('keys an owned remote runtime pane to its own environment', () => {
    expect(resolveCodexPaneSelectionLaneKey('remote:env-owner@@term-1')).toBe('env:env-owner')
  })

  it('never gives an owner-less remote pane a server or the host lane', () => {
    const laneKey = resolveCodexPaneSelectionLaneKey('remote:term-1')
    expect(laneKey).toBe('remote-runtime')
    // Why assert disjointness too: colliding with `host` is the whole failure
    // mode — a local switch would mute a working remote pane.
    expect(laneKey).not.toBe(getCodexSelectionLaneKey())
    expect(isLocalCodexSelectionLaneKey(laneKey)).toBe(false)
  })

  it('keys an SSH-connection pane to a lane no account selection can name', () => {
    const laneKey = resolveCodexPaneSelectionLaneKey('ssh:my-box@@pty-7')
    expect(laneKey).toBe('ssh-connection')
    expect(laneKey).not.toBe(getCodexSelectionLaneKey())
    expect(isLocalCodexSelectionLaneKey(laneKey)).toBe(false)
  })
})

describe('resolveCodexPaneSelectionLane', () => {
  it('reports a usable record as the source', () => {
    expect(resolveCodexPaneSelectionLane({ ptyId: 'pty-1', recordedLaneKey: 'host' })).toEqual({
      laneKey: 'host',
      source: 'recorded'
    })
  })

  // THE regression that matters: over-filtering silently kills the feature.
  it('derives a local host pane that main never recorded', () => {
    for (const recordedLaneKey of [undefined, null, '', '   ']) {
      expect(resolveCodexPaneSelectionLane({ ptyId: 'pty-1', recordedLaneKey })).toEqual({
        laneKey: 'host',
        source: 'derived'
      })
    }
  })

  // Why: the registry accepts any string it finds on disk, including lanes older
  // builds wrote, and a key no switch matches would silently drop the notice.
  it.each(['env:env-1', 'wsl:Ubuntu'])(
    'falls back to the derivation for the unselectable record %s',
    (recordedLaneKey) => {
      expect(resolveCodexPaneSelectionLane({ ptyId: 'pty-1', recordedLaneKey })).toEqual({
        laneKey: 'host',
        source: 'derived'
      })
    }
  )

  it.each([
    ['remote:env-1@@term-1', 'env:env-1'],
    ['ssh:my-box@@pty-7', 'ssh-connection']
  ])('keeps a record from re-keying the foreign pane %s', (ptyId, expectedLaneKey) => {
    // Why: a foreign pane's lane is settled by its id, so a record here can only
    // be a recycled id — and honouring it would mute a working remote terminal.
    expect(resolveCodexPaneSelectionLane({ ptyId, recordedLaneKey: 'host' })).toEqual({
      laneKey: expectedLaneKey,
      source: 'derived'
    })
  })
})

describe('getCodexAccountSwitchLaneMatcher', () => {
  it('scopes a switch made against a runtime environment to that machine', () => {
    const environmentSwitch = getCodexAccountSwitchLaneMatcher({
      owner: { kind: 'environment', environmentId: 'env-1' }
    })
    expect(environmentSwitch('env:env-1')).toBe(true)
    expect(environmentSwitch('host')).toBe(false)
    expect(environmentSwitch('env:env-2')).toBe(false)
  })

  it('never lets a local switch claim a remote or SSH pane', () => {
    const hostSwitch = getCodexAccountSwitchLaneMatcher({ owner: { kind: 'local' } })
    expect(hostSwitch('host')).toBe(true)
    for (const ptyId of ['remote:env-owner@@term-1', 'remote:term-1', 'ssh:my-box@@pty-7']) {
      expect(hostSwitch(resolveCodexPaneSelectionLaneKey(ptyId))).toBe(false)
    }
  })
})

describe('isForeignMachineCodexPtyId', () => {
  it('separates panes whose shell runs on another machine from local ones', () => {
    expect(isForeignMachineCodexPtyId('remote:env-1@@term-1')).toBe(true)
    expect(isForeignMachineCodexPtyId('remote:term-1')).toBe(true)
    expect(isForeignMachineCodexPtyId('ssh:my-box@@pty-7')).toBe(true)
    expect(isForeignMachineCodexPtyId('pty-1')).toBe(false)
  })

  it('agrees with the lane keys, so the sweep and the scan skip the same panes', () => {
    for (const ptyId of ['remote:env-1@@term-1', 'remote:term-1', 'ssh:my-box@@pty-7', 'pty-1']) {
      expect(isLocalCodexSelectionLaneKey(resolveCodexPaneSelectionLaneKey(ptyId))).toBe(
        !isForeignMachineCodexPtyId(ptyId)
      )
    }
  })
})
