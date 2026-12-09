import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { parseCopilotSessionFile } from './session-scanner-copilot-parser'

let root: string | undefined

afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
})

it('takes the folder from session.start and the original prompt as the title', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-copilot-parser-'))
  const path = join(root, 'events.jsonl')
  const records = [
    {
      type: 'session.start',
      data: { sessionId: 'copilot-session', context: { cwd: '/repo/app', branch: 'main' } }
    },
    {
      type: 'session.info',
      data: { message: 'Folder /elsewhere has been added to trusted folders' }
    },
    {
      type: 'user.message',
      data: {
        content: 'fix the login bug',
        transformedContent: '<current_datetime>2026-10-19</current_datetime> injected context'
      }
    }
  ]
  await writeFile(path, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`)

  const session = await parseCopilotSessionFile(
    { path, mtimeMs: 1, modifiedAt: '2026-10-19T00:00:00.000Z' },
    'darwin'
  )

  expect(session).toMatchObject({ cwd: '/repo/app', branch: 'main', title: 'fix the login bug' })
})
