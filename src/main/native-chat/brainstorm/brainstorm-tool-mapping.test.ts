import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { brainstormToolDecision } from '../../../shared/agent-session-brainstorm/brainstorm-read-only-policy'
import type { BrainstormReadOnlyGate } from './brainstorm-read-only-gate'
import {
  brainstormInputFromAcpToolCall,
  brainstormInputFromClaudeTool
} from './brainstorm-tool-mapping'

let root: string
let gate: BrainstormReadOnlyGate
let outside: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'brainstorm-gate-'))
  gate = { scratchDir: join(root, 'scratch'), sessionFolder: join(root, 'session') }
  outside = join(root, 'outside')
  await mkdir(gate.scratchDir, { recursive: true })
  await mkdir(outside, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function claudeWrite(path: string): ReturnType<typeof brainstormToolDecision> {
  return brainstormToolDecision(brainstormInputFromClaudeTool(gate, 'Write', { file_path: path }))
}

describe('read-only gate write confinement', () => {
  it('allows a new file inside scratch', () => {
    expect(claudeWrite(join(gate.scratchDir, 'notes', 'new.md'))).toBe('allow')
  })

  it('allows scratch reached through a link when the target stays inside it', async () => {
    const viaLink = join(root, 'scratch-link')
    await symlink(await realpath(gate.scratchDir), viaLink)
    const input = brainstormInputFromClaudeTool({ ...gate, scratchDir: viaLink }, 'Write', {
      file_path: join(viaLink, 'a.md')
    })
    expect(brainstormToolDecision(input)).toBe('allow')
  })

  it('denies a file reached through a symlink in scratch that points outside', async () => {
    await symlink(outside, join(gate.scratchDir, 'escape'))
    expect(claudeWrite(join(gate.scratchDir, 'escape', 'evil.md'))).toBe('deny')
  })

  it('denies an existing file behind a link in scratch', async () => {
    await writeFile(join(outside, 'target.md'), 'x')
    await symlink(join(outside, 'target.md'), join(gate.scratchDir, 'link.md'))
    expect(claudeWrite(join(gate.scratchDir, 'link.md'))).toBe('deny')
  })

  it('denies a dangling link in scratch', async () => {
    await symlink(join(outside, 'not-yet.md'), join(gate.scratchDir, 'dangling.md'))
    expect(claudeWrite(join(gate.scratchDir, 'dangling.md'))).toBe('deny')
  })

  it('denies a path outside scratch', () => {
    expect(claudeWrite(join(outside, 'x.md'))).toBe('deny')
  })

  it('applies the same confinement to an ACP edit location', async () => {
    await symlink(outside, join(gate.scratchDir, 'escape'))
    const verdict = brainstormToolDecision(
      brainstormInputFromAcpToolCall(gate, {
        kind: 'edit',
        locations: [{ path: join(gate.scratchDir, 'escape', 'evil.md') }]
      })
    )
    expect(verdict).toBe('deny')
  })
})
