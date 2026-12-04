import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeDeleteConversationCopy, copyClaudeConversation } from './claude-conversation-copy'

let root: string
let home: string
let project: string
let source: string
let path: string
let original: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-claude-copy-'))
  home = join(root, 'account')
  project = join(home, 'projects', 'workspace')
  await mkdir(project, { recursive: true })
  source = randomUUID()
  const prompt = randomUUID()
  const answer = randomUUID()
  path = join(project, `${source}.jsonl`)
  original = `${[
    { type: 'user', uuid: prompt, parentUuid: null, message: { role: 'user', content: 'ALPHA' } },
    {
      type: 'assistant',
      uuid: answer,
      parentUuid: prompt,
      message: { role: 'assistant', content: [{ type: 'text', text: 'BRAVO' }] }
    }
  ]
    .map((entry) =>
      JSON.stringify({
        ...entry,
        sessionId: source,
        timestamp: '2026-12-03T00:00:00.000Z',
        isSidechain: false
      })
    )
    .join('\n')}\n`
  await writeFile(path, original)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('copyClaudeConversation', () => {
  it('saves the whole conversation as a new session beside it, leaving the original untouched', async () => {
    const copy = await copyClaudeConversation({
      providerSessionId: source,
      claudeConfigDirs: [join(root, 'other-account'), home]
    })

    expect(copy.sessionId).not.toBe(source)
    expect(copy.filePath).toBe(join(project, `${copy.sessionId}.jsonl`))
    const contents = await readFile(join(project, `${copy.sessionId}.jsonl`), 'utf8')
    expect(contents).toContain('ALPHA')
    expect(contents).toContain('BRAVO')
    expect(await readFile(path, 'utf8')).toBe(original)
    expect((await readdir(project)).sort()).toEqual(
      [`${source}.jsonl`, `${copy.sessionId}.jsonl`].sort()
    )
  })

  it('refuses when no searched home holds the conversation', async () => {
    await expect(
      copyClaudeConversation({
        providerSessionId: source,
        claudeConfigDirs: [join(root, 'other-account')]
      })
    ).rejects.toThrow('No Claude home holds this conversation.')
  })
})

describe('claudeDeleteConversationCopy', () => {
  const deletion = (copy: { sessionId: string; filePath?: string }) =>
    claudeDeleteConversationCopy({
      identity: {
        sessionId: 'chat-1',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      },
      copy,
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: home }
    })

  it("removes the copy's transcript and leaves the original", async () => {
    const copy = await copyClaudeConversation({
      providerSessionId: source,
      claudeConfigDirs: [home]
    })

    await expect(deletion(copy)).resolves.toBe(true)
    expect(await readdir(project)).toEqual([`${source}.jsonl`])
  })

  it('deletes nothing for a path not named for the copy', async () => {
    await expect(deletion({ sessionId: randomUUID(), filePath: path })).resolves.toBe(false)
    await expect(deletion({ sessionId: source })).resolves.toBe(false)
    expect(await readFile(path, 'utf8')).toBe(original)
  })
})
