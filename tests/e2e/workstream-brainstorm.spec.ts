import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readMetadata } from '../../src/cli/runtime/metadata'
import { sendRequest } from '../../src/cli/runtime/transport'
import { createStructuredAgentSessionOperationId } from '../../src/shared/structured-agent-session-mutation'
import { nativeChatScratchFolderFor } from '../../src/main/native-chat/native-chat-scratch-folder'
import type { BrainstormStep } from '../../src/shared/agent-session-brainstorm/brainstorm-steps'
import { computeAgentSessionPayloadFingerprint } from '../../src/shared/agent-session-mutation-envelope'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatView } from './helpers/native-chat-view'
import { expect } from './helpers/quirky-app'
import { SUPPORTED, test } from './helpers/structured-claude-stub'

const savedPipeline = `id: fixture-brainstorm
name: Saved Brainstorm Fixture
description: Isolated native brainstorm fixture
defaultFor: []
stages:
  - id: brainstorm
    name: Brainstorm
    skill: quirk:brainstorming
    interactive: true
    cast:
      primary:
        kind: agent
        agent: claude
      fallbacks: []
    rounds: null
    gate:
      kind: approval
    prompt: Scope the sample export
`

const firstStep: BrainstormStep = {
  v: 1,
  kind: 'questions',
  stage: 'questions',
  title: 'Choose the export shape',
  questions: [{ id: 'columns', type: 'text', prompt: 'Which columns belong in the export?' }]
}

test.use({ seedTestRepo: false })

test('a saved Brainstorm opens its own live read-only card and reads only current members', async ({
  electronApp,
  quirkyPage: page,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the inert Claude stub is POSIX-only')
  const { userData, home } = await electronApp.evaluate(({ app }) => ({
    userData: app.getPath('userData'),
    home: app.getPath('home')
  }))
  const claudeHome = join(home, '.claude')
  const installPath = join(claudeHome, 'plugins', 'cache', 'fixture', 'quirk', '1.0.0')
  const skillDir = join(installPath, 'skills', 'brainstorming')
  const memberDir = join(home, 'member')
  const foreignDir = join(home, 'foreign')
  const workspaceDir = join(home, 'workspaces')
  await Promise.all(
    [skillDir, memberDir, foreignDir, workspaceDir].map((dir) => mkdir(dir, { recursive: true }))
  )
  await Promise.all([
    writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: brainstorming\ndescription: Inert fixture\n---\n'
    ),
    writeFile(
      join(claudeHome, 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        version: 2,
        plugins: { 'quirk@fixture': [{ scope: 'user', installPath }] }
      })
    ),
    writeFile(
      join(claudeHome, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'quirk@fixture': true } })
    ),
    writeFile(join(memberDir, 'sample.txt'), 'member working copy\n'),
    writeFile(join(foreignDir, 'sample.txt'), 'unattached folder\n')
  ])

  const { id, member, foreign, sessionId, ordinarySessionId } = await page.evaluate(
    async ({ command, memberDir, foreignDir, workspaceDir, savedPipeline }) => {
      await window.__store?.getState().updateSettings({
        workspaceDir,
        defaultTuiAgent: 'claude',
        agentCmdOverrides: { claude: command }
      })
      const { workstreams, projectGroups, folderWorkspaces } = window.api
      const group = await projectGroups.create({ name: 'Fixture folders' })
      const memberFolder = await folderWorkspaces.create({
        projectGroupId: group.id,
        folderPath: memberDir
      })
      const foreignFolder = await folderWorkspaces.create({
        projectGroupId: group.id,
        folderPath: foreignDir
      })
      const member = `folder:${memberFolder.id}` as const
      const foreign = `folder:${foreignFolder.id}` as const
      const { workstream } = await workstreams.create({
        name: 'Sample export',
        orchestratorAgent: 'claude'
      })
      const id = workstream.id
      await workstreams.attachMember({ id, hostId: 'local', workspaceKey: member })
      await workstreams.pipelineSaveYaml({ id: 'fixture-brainstorm', rawYaml: savedPipeline })
      const applied = await workstreams.pipelineApply({ id, pipelineId: 'fixture-brainstorm' })
      const state = applied.workstream.pipelineRun?.stages.brainstorm
      if (
        state?.status !== 'waiting-on-you' ||
        state.sessions.length !== 1 ||
        !state.sessions[0] ||
        !workstream.orchestrator.agentSessionId
      ) {
        throw new Error(`No single interactive stage binding: ${JSON.stringify(state)}`)
      }
      window.__store?.getState().openWorkstreamDashboard(id)
      return {
        id,
        member,
        foreign,
        sessionId: state.sessions[0].sessionId,
        ordinarySessionId: workstream.orchestrator.agentSessionId
      }
    },
    {
      command: buildFakeAgentCommandOverride(claudeStub.command),
      memberDir,
      foreignDir,
      workspaceDir,
      savedPipeline
    }
  )

  await page.getByRole('button', { name: /^Open Brainstorm session$/i }).click()
  const chat = chatView(page)
  await expect(chat.locator('[data-brainstorm-chip]')).toHaveText('Read-only until hand-off')
  const firstTurn = chat.getByRole('region', { name: 'Turn 1', exact: true })
  await expect(firstTurn.getByText('Brainstorm: started', { exact: true })).toBeVisible()
  await expect(firstTurn.getByText('Stub reply.', { exact: true })).toBeVisible()

  const callFrom = (session: string, method: string, params: unknown) =>
    sendRequest(readMetadata(userData), method, params, 5_000, {
      orchestrationCompatibilityEvidence: { agentSessionId: session }
    })
  const brainstorm = (
    verb: 'status' | 'step',
    fields: Record<string, unknown>,
    session = sessionId
  ) => {
    const method = `agentSession.brainstorm.${verb}`
    return callFrom(session, method, {
      envelope: {
        sessionId: session,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: 1,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method,
          sessionId: session,
          fields
        })
      },
      ...fields
    })
  }
  const inspect = (workspaceKey: string, session = sessionId) =>
    callFrom(session, 'workstream.stageInspect', {
      id,
      operation: 'file',
      member: workspaceKey,
      path: 'sample.txt'
    })

  await expect
    .poll(() => brainstorm('status', { text: 'Reading the selected folder' }))
    .toMatchObject({
      ok: true,
      result: { ok: true }
    })
  await expect(chat.locator('[data-brainstorm-status]')).toContainText(
    'Reading the selected folder'
  )
  await expect(inspect(member)).resolves.toMatchObject({
    ok: true,
    result: { kind: 'file', content: 'member working copy\n' }
  })
  await expect(inspect(foreign)).resolves.toMatchObject({
    ok: false,
    error: { code: 'unauthorized' }
  })
  await expect(inspect(member, ordinarySessionId)).resolves.toMatchObject({
    ok: false,
    error: { code: 'unauthorized' }
  })
  await expect(
    brainstorm('status', { text: 'Ordinary chat' }, ordinarySessionId)
  ).resolves.toMatchObject({
    ok: false,
    error: { code: 'no-brainstorm' }
  })
  const scratch = nativeChatScratchFolderFor(userData, sessionId)
  const file = join(scratch, 'fixture-step.json')
  await mkdir(scratch, { recursive: true })
  await writeFile(file, JSON.stringify(firstStep))
  await expect(brainstorm('step', { file })).resolves.toMatchObject({
    ok: true,
    result: { stepId: '0001' }
  })
  const card = chat.getByRole('region', { name: firstStep.title, exact: true })
  await expect(
    card.getByRole('textbox', { name: 'Which columns belong in the export?' })
  ).toBeVisible()

  await page.evaluate(
    async ({ id, member }) => {
      await window.api.workstreams.detachMember({ id, hostId: 'local', workspaceKey: member })
    },
    { id, member }
  )
  await expect(inspect(member)).resolves.toMatchObject({
    ok: false,
    error: { code: 'unauthorized' }
  })

  const switched = await page.evaluate(
    async ({ id, savedPipeline }) => {
      const { workstreams } = window.api
      const rawYaml = savedPipeline
        .replace('id: fixture-brainstorm', 'id: fixture-noninteractive')
        .replace('interactive: true', 'interactive: false')
      await workstreams.pipelineSaveYaml({ id: 'fixture-noninteractive', rawYaml })
      return workstreams.pipelineSwitch({
        id,
        pipelineId: 'fixture-noninteractive',
        startStageId: 'brainstorm'
      })
    },
    { id, savedPipeline }
  )
  expect(switched.workstream.pipelineRun?.stages.brainstorm).toMatchObject({
    status: 'open',
    sessions: []
  })
})
