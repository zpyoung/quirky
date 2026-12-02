import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { nativeChatScratchFolderFor } from '../native-chat-scratch-folder'
import { handoffTranscriptPath, writeHandoffTranscript } from './handoff-transcript-file'

const scratch: string[] = []
afterEach(() => {
  for (const dir of scratch.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function stateDirectory(): string {
  const dir = mkdtempSync(join(tmpdir(), 'quirky-handoff-transcript-'))
  scratch.push(dir)
  return dir
}

describe('the handoff transcript file', () => {
  it('lives in the chat scratch folder under handoffs, named for the switch item', () => {
    const state = stateDirectory()
    expect(
      handoffTranscriptPath({
        stateDirectory: state,
        sessionId: 'chat-1',
        switchItemId: 'switch-7'
      })
    ).toBe(join(nativeChatScratchFolderFor(state, 'chat-1'), 'handoffs', 'switch-7.md'))
  })

  it('keeps an item id with path characters inside the handoffs folder', () => {
    const state = stateDirectory()
    const path = handoffTranscriptPath({
      stateDirectory: state,
      sessionId: 'chat-1',
      switchItemId: '../escape/switch:1'
    })
    expect(path).toBe(
      join(nativeChatScratchFolderFor(state, 'chat-1'), 'handoffs', '.._escape_switch_1.md')
    )
  })

  it('writes the text, creates the folders owner-only, and returns the absolute path', async () => {
    const state = stateDirectory()
    const target = { stateDirectory: state, sessionId: 'chat-1', switchItemId: 'switch-7' }

    const path = await writeHandoffTranscript({ ...target, text: 'User: hello\nClaude: hi' })

    expect(isAbsolute(path)).toBe(true)
    expect(path).toBe(handoffTranscriptPath(target))
    expect(readFileSync(path, 'utf8')).toBe('User: hello\nClaude: hi')
    const handoffsFolder = join(nativeChatScratchFolderFor(state, 'chat-1'), 'handoffs')
    expect(statSync(handoffsFolder).isDirectory()).toBe(true)
    expect(statSync(handoffsFolder).mode & 0o777).toBe(0o700)
    expect(statSync(path).mode & 0o077).toBe(0)
  })

  it('overwrites an earlier transcript for the same switch item', async () => {
    const state = stateDirectory()
    const target = { stateDirectory: state, sessionId: 'chat-1', switchItemId: 'switch-7' }
    await writeHandoffTranscript({ ...target, text: 'first' })

    const path = await writeHandoffTranscript({ ...target, text: 'second' })

    expect(readFileSync(path, 'utf8')).toBe('second')
  })

  it('keeps two switches of one chat in separate files', async () => {
    const state = stateDirectory()
    const first = await writeHandoffTranscript({
      stateDirectory: state,
      sessionId: 'chat-1',
      switchItemId: 'switch-1',
      text: 'one'
    })
    const second = await writeHandoffTranscript({
      stateDirectory: state,
      sessionId: 'chat-1',
      switchItemId: 'switch-2',
      text: 'two'
    })

    expect(first).not.toBe(second)
    expect(readFileSync(first, 'utf8')).toBe('one')
    expect(readFileSync(second, 'utf8')).toBe('two')
  })
})
