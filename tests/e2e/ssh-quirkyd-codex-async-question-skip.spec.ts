import { CODEX_ASYNC_QUESTION_TOOL } from '../../src/shared/codex-async-question-input'
import { isRemoteRuntimePtyId } from '../../src/shared/remote-runtime-pty-id'
import { quotePosixShell } from '../../src/shared/shell-argument-quoting'
import { expect, test } from './helpers/quirky-app'
import {
  expectPaneText,
  launchManagedWorkspace,
  openTerminalTab,
  skipUnlessManagedDockerHost,
  typeInTerminal,
  withManagedHost
} from './helpers/quirkyd-managed-workspace'
import { focusActiveTerminalInput, waitForActivePanePtyId } from './helpers/terminal'

skipUnlessManagedDockerHost()

function postCodexHook(payload: Record<string, unknown>): string {
  return [
    'curl --fail --silent --show-error --max-time 5',
    '"http://127.0.0.1:${QUIRKY_AGENT_HOOK_PORT}/hook/codex"',
    '-H "X-Quirky-Agent-Hook-Token: ${QUIRKY_AGENT_HOOK_TOKEN}"',
    '--data-urlencode "paneKey=${QUIRKY_PANE_KEY}" --data-urlencode "tabId=${QUIRKY_TAB_ID}"',
    '--data-urlencode "worktreeId=${QUIRKY_WORKTREE_ID}" --data-urlencode "env=${QUIRKY_AGENT_HOOK_ENV}"',
    '--data-urlencode "version=${QUIRKY_AGENT_HOOK_VERSION}"',
    `--data-urlencode ${quotePosixShell(`payload=${JSON.stringify(payload)}`)}`
  ].join(' ')
}

test('an accepted skip byte clears the async question on its managed SSH owner', async (// oxlint-disable-next-line no-empty-pattern -- The managed-host fixture owns the app and SSH target.
{}, testInfo) => {
  test.setTimeout(10 * 60_000)
  await withManagedHost(testInfo, async (fixture) => {
    const { page, seeded } = await launchManagedWorkspace(fixture)
    const tabId = await openTerminalTab(page, seeded.worktreeId)
    expect(isRemoteRuntimePtyId(await waitForActivePanePtyId(page))).toBe(true)

    const prompt = 'Synthetic managed Codex turn'
    const question = 'Which fixture database?'
    const turn = { turn_id: 'managed-ask-turn' }
    const readOwnerStatus = () =>
      page.evaluate(
        (tabId) =>
          Object.values(window.__store?.getState().agentStatusByPaneKey ?? {}).find(
            (row) => row.tabId === tabId && row.agentType === 'codex'
          ) ?? null,
        tabId
      )

    // The remote PTY receives actual keyboard bytes; the hook protocol, not the renderer, seeds the question.
    await typeInTerminal(
      page,
      tabId,
      [
        postCodexHook({ ...turn, hook_event_name: 'UserPromptSubmit', prompt }),
        postCodexHook({
          ...turn,
          hook_event_name: 'PreToolUse',
          tool_name: CODEX_ASYNC_QUESTION_TOOL,
          tool_use_id: 'managed-ask-call',
          tool_input: { questions: [{ title: question }] }
        }),
        '( saved_tty=$(stty -g) && trap \'stty "$saved_tty"\' EXIT && stty -echo -icanon && ' +
          'printf "OWNER_%s\\n" READY && ' +
          'for round in 1 2; do IFS= read -r -N 1 -t 45 byte || exit 1; ' +
          'hex=$(printf "%s" "$byte" | od -An -tx1 | tr -d " \\n"); ' +
          'printf "OWNER_BYTE_%s_%s\\n" "$round" "$hex"; done; ' +
          'IFS= read -r -N 1 -t 90 )'
      ].join(' && ')
    )
    await expectPaneText(page, tabId, 'OWNER_READY')
    await expect.poll(readOwnerStatus).toMatchObject({
      prompt,
      state: 'waiting',
      toolName: CODEX_ASYNC_QUESTION_TOOL,
      interactivePrompt: expect.stringContaining(question)
    })

    await focusActiveTerminalInput(page)
    await page.keyboard.press('x')
    await expectPaneText(page, tabId, 'OWNER_BYTE_1_78')
    expect(await readOwnerStatus()).toMatchObject({ state: 'waiting' })

    await page.keyboard.press('Control+BracketRight')
    await expectPaneText(page, tabId, 'OWNER_BYTE_2_1d')
    await expect.poll(readOwnerStatus).toMatchObject({ state: 'working' })
    expect((await readOwnerStatus())?.interactivePrompt).toBeUndefined()
  })
})
