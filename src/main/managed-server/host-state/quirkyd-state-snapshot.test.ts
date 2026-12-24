import { describe, expect, it } from 'vitest'

import {
  captureQuirkydStateSnapshotCommand,
  clearQuirkydStateSnapshotMembersCommand,
  compareQuirkydStateSnapshotCommand,
  quirkydSnapshotDirName,
  parseQuirkydSnapshotCapture,
  parseQuirkydSnapshotPresence,
  parseQuirkydSnapshotRestore,
  restoreQuirkydStateSnapshotCommand,
  QUIRKYD_STATE_MUTATION_DEADLINE_SECONDS
} from './quirkyd-state-snapshot'
import { newestStateMtimeCommand, parseNewestStateMtimeSeconds } from './quirkyd-state-newest-mtime'
import {
  QUIRKYD_SNAPSHOT_EXCLUDED,
  QUIRKYD_SNAPSHOT_MEMBERS
} from './quirkyd-state-snapshot-members'

const ROOT = '/home/u/.quirky'
const SNAP = '/home/u/.quirky-remote/quirkyd-state-snapshots/pre-0.2.0+bb01-1000'
const BASE = '/home/u/.quirky-remote'

/** Every `for m in <members>;` list a command walks. */
function memberLists(command: string): string[] {
  return [...command.matchAll(/for m in ([^;]+);/g)].map((match) => match[1])
}

/** The work inside the lock-and-deadline wrapper, with its quoting undone. */
function innerScript(command: string): string {
  return command.replaceAll(`'\\''`, `'`)
}

describe('capturing the pre-activation snapshot', () => {
  it('captures the profile state a rollback needs', () => {
    expect(memberLists(captureQuirkydStateSnapshotCommand(ROOT, SNAP, BASE))).toEqual([
      QUIRKYD_SNAPSHOT_MEMBERS.join(' ')
    ])
  })

  // The live daemon owns <root>/daemon and outlives every restart. Restoring a stale copy of
  // its socket, PID record and token would break the fence that keeps its terminals adoptable.
  it.each(QUIRKYD_SNAPSHOT_EXCLUDED)('never captures, removes or restores over %s', (excluded) => {
    const commands = [
      captureQuirkydStateSnapshotCommand(ROOT, SNAP, BASE),
      restoreQuirkydStateSnapshotCommand(ROOT, SNAP, BASE),
      clearQuirkydStateSnapshotMembersCommand(ROOT, BASE),
      compareQuirkydStateSnapshotCommand(ROOT, SNAP)
    ]
    for (const list of commands.flatMap(memberLists)) {
      expect(list.split(' ')).not.toContain(excluded)
    }
  })

  it('writes the archive under a temp name and renames, so a killed deploy leaves no torn tar', () => {
    const command = captureQuirkydStateSnapshotCommand(ROOT, SNAP, BASE)
    expect(command).toContain('.partial')
    expect(command.indexOf('tar -C')).toBeLessThan(
      command.indexOf('mv "$archive.partial" "$archive"')
    )
  })

  it.each([
    ['CAPTURED', 'captured'],
    ['EMPTY', 'empty'],
    ['tar: broken', 'failed'],
    ['', 'failed'],
    // A gateway that merges stderr into stdout appends bash's job notice after the verdict (#30491).
    ['CAPTURED\r\nsh: line 1:  2468 Terminated   ( while sleep 60 ... )\n', 'captured'],
    ['FAILED\nCAPTURED-looking noise', 'failed']
  ])('parses %j as %s', (output, expected) => {
    expect(parseQuirkydSnapshotCapture(output)).toBe(expected)
  })

  it('keys the snapshot dir on both version and time, so a retry cannot overwrite one', () => {
    expect(quirkydSnapshotDirName('0.2.0+bb01', 1000)).not.toBe(
      quirkydSnapshotDirName('0.2.0+bb01', 2000)
    )
  })
})

describe('the host-side guard around every state mutation', () => {
  it.each([
    ['capture', () => captureQuirkydStateSnapshotCommand(ROOT, SNAP, BASE)],
    ['restore', () => restoreQuirkydStateSnapshotCommand(ROOT, SNAP, BASE)],
    ['clear', () => clearQuirkydStateSnapshotMembersCommand(ROOT, BASE)]
  ])('%s runs under the host lock and a host-enforced deadline', (_label, build) => {
    const command = build()
    expect(command).toContain(
      `quirky_deadline="timeout -s KILL ${QUIRKYD_STATE_MUTATION_DEADLINE_SECONDS}"`
    )
    expect(command).toContain('quirky_state_group $quirky_deadline sh -c')
    expect(innerScript(command)).toContain(`lock='${BASE}/quirkyd-state-mutation.lock'`)
    expect(command).toContain('echo STATE_MUTATION_DEADLINE')
  })
})

describe('restoring the snapshot', () => {
  it('proves the archive extracts before clearing the live members', () => {
    const command = innerScript(restoreQuirkydStateSnapshotCommand(ROOT, SNAP, BASE))
    const extract = command.indexOf('tar -C "$stage" -xf "$archive"')
    expect(extract).toBeGreaterThan(-1)
    expect(extract).toBeLessThan(command.indexOf('rm -rf "$root/$m"'))
  })

  it('reports a missing archive instead of extracting nothing and claiming success', () => {
    expect(restoreQuirkydStateSnapshotCommand(ROOT, SNAP, BASE)).toContain('echo MISSING')
    expect(parseQuirkydSnapshotRestore('MISSING')).toBe('missing')
    expect(parseQuirkydSnapshotRestore('RESTORED')).toBe('restored')
    expect(parseQuirkydSnapshotRestore('FAILED')).toBe('failed')
    expect(parseQuirkydSnapshotRestore('RESTORED\nsh: line 1: 13 Terminated')).toBe('restored')
  })

  it.each([
    ['PRESENT', 'present'],
    ['ABSENT', 'absent'],
    ['', 'unverifiable'],
    ['bash: tar: command not found', 'unverifiable']
  ])('reads snapshot presence %j as %s, never treating silence as absence', (out, expected) => {
    expect(parseQuirkydSnapshotPresence(out)).toBe(expected)
  })
})

describe('detecting writes since activation', () => {
  it.each([
    ['1700000000', 1_700_000_000],
    ['UNKNOWN', null],
    ['', null]
  ])('parses %s', (output, expected) => {
    expect(parseNewestStateMtimeSeconds(output)).toBe(expected)
  })

  it('looks at the same members the snapshot covers', () => {
    const command = newestStateMtimeCommand(ROOT)
    for (const member of QUIRKYD_SNAPSHOT_MEMBERS) {
      expect(command).toContain(`'${member}'`)
    }
  })
})
