/**
 * #29973: a phone paired straight to a headless `quirky serve` sees the Claude chat in Session
 * History, but not the one-shot request Quirky ran in the same folder to name that chat.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { buildConversationNamePrompt } from '../../src/shared/conversation-name-generation'
import type { AiVaultSession } from '../../src/shared/ai-vault-types'

function transcript(sessionId: string, cwd: string, turns: [string, string][]): string {
  return turns
    .map(([role, content], index) =>
      JSON.stringify({
        type: role,
        sessionId,
        timestamp: new Date(Date.UTC(2026, 9, 17, 3, 13, 49 + index)).toISOString(),
        cwd,
        entrypoint: 'sdk-cli',
        message: { role, content }
      })
    )
    .join('\n')
    .concat('\n')
}

test('Phone History hands off the exact saved session and hides chat-naming requests', async ({
  testRepoPath
}) => {
  test.setTimeout(240_000)
  const host = await launchHeadlessPairedRuntimeHost({ pairingScope: 'mobile' })
  const phone = pairMobileClient(host.offer)
  try {
    const claudeHome = host.env.CLAUDE_CONFIG_DIR ?? path.join(host.env.HOME ?? '', '.claude')
    const projectDir = path.join(claudeHome, 'projects', testRepoPath.replace(/[^\w]/g, '-'))
    mkdirSync(projectDir, { recursive: true })
    const chatId = randomUUID()
    const anotherId = randomUUID()
    const nameRequestId = randomUUID()
    writeFileSync(
      path.join(projectDir, `${chatId}.jsonl`),
      transcript(chatId, testRepoPath, [
        ['user', 'Refactor the codebase'],
        ['assistant', 'Starting on the refactor.']
      ])
    )
    writeFileSync(
      path.join(projectDir, `${anotherId}.jsonl`),
      transcript(anotherId, testRepoPath, [
        ['user', 'Investigate the build'],
        ['assistant', 'The build is failing.']
      ])
    )
    writeFileSync(
      path.join(projectDir, `${nameRequestId}.jsonl`),
      transcript(nameRequestId, testRepoPath, [
        ['user', buildConversationNamePrompt({ firstPrompt: 'Refactor the codebase' })],
        ['assistant', 'Refactor the codebase']
      ])
    )

    const history = await phone.call<{ sessions: AiVaultSession[] }>('aiVault.listSessions', {
      limit: 50,
      force: true
    })

    const listedIds = history.sessions.map((row) => row.sessionId)
    expect(listedIds).toContain(chatId)
    expect(listedIds).not.toContain(nameRequestId)

    const source = history.sessions.find(({ sessionId }) => sessionId === chatId)
    if (!source) {
      throw new Error('The saved source was not listed')
    }
    const ref = {
      id: source.id,
      agent: source.agent,
      sessionId: source.sessionId,
      filePath: source.filePath,
      cwd: testRepoPath
    }
    const prompts = await phone.call<{ focused: string; full: string }>(
      'aiVault.prepareHistoryHandoff',
      { source: ref }
    )
    expect(prompts.focused).toContain('Starting on the refactor.')
    expect(prompts.focused).not.toContain('The build is failing.')
    expect(prompts.full).toContain(path.join(projectDir, `${chatId}.jsonl`))
    expect(prompts.full).not.toContain(anotherId)
    const mismatched = await phone.request('aiVault.prepareHistoryHandoff', {
      source: {
        ...ref,
        sessionId: anotherId,
        filePath: path.join(projectDir, `${anotherId}.jsonl`)
      }
    })
    expect(mismatched).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('no longer available') }
    })
  } finally {
    phone.dispose()
    await host.dispose()
  }
})
