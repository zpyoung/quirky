import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { claudeSessionIdForQuirkySession } from '../claude/claude-structured-session-id'
import { purgeStructuredClaudeTranscripts } from './structured-claude-transcript-purge'

const { roots } = vi.hoisted(() => ({ roots: { projects: '' } }))
vi.mock(import('./session-scanner-roots'), async (importOriginal) => ({
  ...(await importOriginal()),
  claudeProjectsRootDirs: (options: { claudeProjectsDir?: string }) => [
    options.claudeProjectsDir ?? roots.projects
  ]
}))
vi.mock(import('./session-scanner-service-spawn'), async (importOriginal) => ({
  ...(await importOriginal()),
  purgeClaudeSearchInService: async () => undefined
}))

let home: string | undefined

afterEach(async () => {
  if (home) {
    await rm(home, { recursive: true, force: true })
    home = undefined
  }
})

it('purges an exact unproved Claude ID and its companion files without touching a similar ID', async () => {
  home = await mkdtemp(join(tmpdir(), 'bot-transcript-purge-'))
  roots.projects = join(home, 'projects')
  const project = join(roots.projects, 'bot-home')
  const sessionId = 'known-bot-session'
  const id = claudeSessionIdForQuirkySession(sessionId)
  const transcript = join(project, `${id}.jsonl`)
  const unrelated = join(project, `${id}-other.jsonl`)
  const companion = join(project, id, 'subagents')
  const environment = join(home, 'session-env', id)
  await mkdir(companion, { recursive: true })
  await mkdir(environment, { recursive: true })
  await Promise.all([
    writeFile(transcript, 'private'),
    writeFile(join(companion, 'agent.jsonl'), 'private subagent'),
    writeFile(join(environment, 'setup.sh'), 'private environment'),
    writeFile(unrelated, 'keep')
  ])

  const store = { getRecord: () => null, listRecords: () => [] }
  await purgeStructuredClaudeTranscripts(store, sessionId)
  await purgeStructuredClaudeTranscripts(store, sessionId)

  await expect(readFile(transcript)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(join(companion, 'agent.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(join(environment, 'setup.sh'))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(unrelated, 'utf8')).resolves.toBe('keep')
})
