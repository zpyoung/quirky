import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { prepareLegacyTranscriptImport } from './journal-legacy-import'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

it('imports only the active Kimi branch, and only into the recorded workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-kimi-history-'))
  roots.push(root)
  const providerSessionId = 'session_kimi'
  const workspaceCwd = join(root, 'workspace')
  const otherWorkspace = join(root, 'other')
  const filePath = join(
    root,
    'sessions',
    'wd_workspace',
    providerSessionId,
    'agents/main/wire.jsonl'
  )
  await mkdir(dirname(filePath), { recursive: true })
  await mkdir(workspaceCwd)
  await mkdir(otherWorkspace)
  await writeFile(
    join(root, 'session_index.jsonl'),
    JSON.stringify({ sessionId: providerSessionId, workDir: workspaceCwd }) + '\n'
  )
  const message = (id: string, content: string) => ({
    type: 'context.append_message',
    message: { role: 'user', id, content, origin: { kind: 'user' } }
  })
  await writeFile(
    filePath,
    [
      message('original', 'Keep this turn'),
      message('undone', 'Do not show the undone turn'),
      { type: 'agent.switched', branch: 'rewrite', base: { branch: 'main', line: 1 } },
      message('replacement', 'Show the new branch')
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n'
  )
  const read = (cwd: string) =>
    prepareLegacyTranscriptImport({
      agent: 'kimi',
      sessionId: providerSessionId,
      options: { filePath, source: { providerSessionId, workspaceCwd: cwd } }
    })
  const result = await read(workspaceCwd)
  expect(result.ok && result.items.map(({ body }) => body)).toEqual([
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Keep this turn' }] },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Show the new branch' }] }
  ])
  expect(await read(otherWorkspace)).toMatchObject({
    ok: false,
    error: expect.stringContaining('another directory')
  })
})

it('uses the Copilot start header to refuse a conversation with a different file identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-copilot-history-'))
  roots.push(root)
  const providerSessionId = 'copilot-session'
  const workspaceCwd = join(root, 'workspace')
  const filePath = join(root, 'session-state', providerSessionId, 'events.jsonl')
  await mkdir(dirname(filePath), { recursive: true })
  const read = async (headerId: string) => {
    await writeFile(
      filePath,
      [
        { type: 'session.start', data: { sessionId: headerId, context: { cwd: workspaceCwd } } },
        { type: 'assistant.message', id: 'reply', data: { content: 'A stored answer' } },
        {
          type: 'assistant.message',
          id: 'child',
          agentId: 'child-1',
          data: { content: 'A child reply' }
        }
      ]
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n'
    )
    return prepareLegacyTranscriptImport({
      agent: 'copilot',
      sessionId: providerSessionId,
      options: { filePath, source: { providerSessionId, workspaceCwd } }
    })
  }
  const result = await read(providerSessionId)
  expect(result.ok && result.items.map(({ body }) => body)).toEqual([
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'A stored answer' }] }
  ])
  expect(await read('other-session')).toMatchObject({
    ok: false,
    error: expect.stringContaining('does not match its file identity')
  })
})
