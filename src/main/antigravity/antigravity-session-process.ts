import { existsSync } from 'node:fs'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { acpRunFolder } from '../acp/acp-private-temp'
import type { AcpSessionStore, AcpStoredSessionProcess } from '../acp/acp-session-store'
import { AgentSessionAcquisitionRefusal } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { getAntigravityAccountService } from './native-account-host'
import {
  ANTIGRAVITY_APP_DATA,
  ANTIGRAVITY_STORE_FOLDERS,
  antigravityConversationExists,
  antigravityConversationSlot,
  antigravityLegacyStore,
  antigravityNativeStore,
  copyAntigravityConversation,
  deleteAntigravityConversation,
  ensureAntigravityPrivateDirectory
} from './antigravity-conversation-store'
import {
  antigravityExecutionHome,
  antigravityLoginFingerprint,
  readAntigravityProcessLogin,
  readAntigravityTerminalLogin,
  refreshAntigravityChatLogin,
  resolveAntigravityIsolatedLogin,
  writeAntigravityProcessLogin,
  type AntigravityChatAccountKey,
  type AntigravityLoginSnapshot
} from './antigravity-isolated-login'
import { answerAntigravityChatAuth } from './antigravity-chat-account'

export const ANTIGRAVITY_NATIVE_COMMAND = 'agy'

export {
  readSelectedAntigravityChatAccountKey,
  type AntigravityChatAccountKey
} from './antigravity-isolated-login'

export type AntigravityChatLaunchAccount = Readonly<{
  accountKey: AntigravityChatAccountKey | null
  generation: string
}>
type AccountBinding = { fence: number; account: AntigravityChatLaunchAccount }
const liveAccounts = new Map<string, AccountBinding>()

/** The protected snapshot this exact child received, not the host's current selection. */
export function readAntigravityChatLaunchAccount(
  sessionId: string,
  fence: number
): AntigravityChatLaunchAccount | null {
  const live = liveAccounts.get(sessionId)
  return live?.fence === fence ? live.account : null
}

export async function openAntigravityProcessHome(
  dataDirectory: string,
  native: boolean,
  env: Record<string, string>,
  args: string[]
): Promise<AcpStoredSessionProcess & { appData: string }> {
  const home = await acpRunFolder(join(dataDirectory, 'acp-temp', 'antigravity-home'))
  const appData = join(home.path, ANTIGRAVITY_APP_DATA)
  try {
    await mkdir(appData, { mode: 0o700 })
    if (native) {
      const cache = join(appData, 'cache')
      await mkdir(cache, { mode: 0o700 })
      // Native agy consults this marker before trying the host keyring. Keep the ACP file-storage
      // flag as well so the managed and native servers never share the terminal's credential slot.
      await writeFile(join(cache, 'antigravity-keyring-unavailable'), '1', { mode: 0o600 })
    }
    return {
      appData,
      args: native
        ? [...args, '--gemini-dir', home.path, '--app-data-dir', ANTIGRAVITY_APP_DATA]
        : args,
      env: {
        ...env,
        ...(native ? { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } : {}),
        GEMINI_HOME: home.path,
        TMPDIR: home.path,
        TMP: home.path,
        TEMP: home.path
      },
      cleanup: home.remove
    }
  } catch (error) {
    await home.remove()
    throw error
  }
}

async function openChatHome(input: {
  dataDirectory: string
  native: boolean
  env: Record<string, string>
  args: string[]
  slot: string
  login: AntigravityLoginSnapshot | null
}): Promise<AcpStoredSessionProcess> {
  const child = await openAntigravityProcessHome(
    input.dataDirectory,
    input.native,
    input.env,
    input.args
  )
  try {
    for (const dir of ANTIGRAVITY_STORE_FOLDERS) {
      await ensureAntigravityPrivateDirectory(join(input.slot, dir))
      await symlink(join(input.slot, dir), join(child.appData, dir), 'dir')
    }
    const { login } = input
    if (login) {
      writeAntigravityProcessLogin(child.appData, login.contents)
    }
    return {
      ...child,
      cleanup: async () => {
        try {
          if (login?.chatLogin || login?.accountId) {
            const refreshed = await readAntigravityProcessLogin(child.appData)
            if (refreshed && refreshed !== login.contents) {
              if (login.chatLogin) {
                refreshAntigravityChatLogin(input.dataDirectory, login.contents, refreshed)
              } else if (login.accountId) {
                await getAntigravityAccountService({ runtime: 'host' }).saveChatLoginRefresh(
                  login.accountId,
                  login.contents,
                  refreshed
                )
              }
            }
          }
        } catch {
          console.warn('[antigravity] The refreshed chat login could not be saved.')
        } finally {
          await child.cleanup()
        }
      }
    }
  } catch (error) {
    await child.cleanup()
    throw error
  }
}

async function existingSource(input: {
  dataDirectory: string
  sessionId: string
  providerSessionId: string
  home: string
}): Promise<string | null> {
  const { dataDirectory, sessionId, providerSessionId, home } = input
  for (const source of [
    antigravityConversationSlot(dataDirectory, sessionId),
    antigravityLegacyStore(dataDirectory),
    antigravityNativeStore(home)
  ]) {
    if (await antigravityConversationExists(source, providerSessionId)) {
      return source
    }
  }
  return null
}

export const ANTIGRAVITY_SESSION_STORE: AcpSessionStore = {
  async prepare({ dataDirectory, sessionId, launch, assertCurrent }) {
    const native = launch.spec.command === ANTIGRAVITY_NATIVE_COMMAND
    const home = antigravityExecutionHome(homedir())
    const slot = antigravityConversationSlot(dataDirectory, sessionId)
    await ensureAntigravityPrivateDirectory(slot)
    const providerSessionId = launch.resume?.sessionId
    const source = providerSessionId
      ? await existingSource({ dataDirectory, sessionId, providerSessionId, home })
      : null
    const fromManaged =
      source === antigravityLegacyStore(dataDirectory) ||
      launch.resume?.cursor?.startsWith('agy-slot:managed:') === true
    if (
      !native &&
      (source === antigravityNativeStore(home) ||
        launch.resume?.cursor?.startsWith('agy-slot:native:') ||
        existsSync(join(slot, '.native-fork')))
    ) {
      throw new Error('Install native agy on this host to continue this Antigravity chat.')
    }
    const login = await resolveAntigravityIsolatedLogin({
      dataDirectory,
      native,
      home,
      preferLegacy: fromManaged
    })
    if (native && !login) {
      answerAntigravityChatAuth(false)
      throw new AgentSessionAcquisitionRefusal(
        'Sign in to Antigravity on this host.',
        'notSignedIn'
      )
    }
    assertCurrent()
    if (source && source !== slot && providerSessionId) {
      if (!(await copyAntigravityConversation(source, slot, providerSessionId, assertCurrent))) {
        throw new Error('The saved Antigravity conversation is no longer available.')
      }
    }
    assertCurrent()
    const child = await openChatHome({
      dataDirectory,
      native,
      env: launch.env,
      args: launch.args,
      slot,
      login
    })
    let binding: AccountBinding | undefined
    return {
      ...child,
      onStarted(fence, generation) {
        binding = { fence, account: { accountKey: login?.accountId ?? null, generation } }
        liveAccounts.set(sessionId, binding)
      },
      cleanup() {
        if (binding && liveAccounts.get(sessionId) === binding) {
          liveAccounts.delete(sessionId)
        }
        return child.cleanup()
      }
    }
  },
  async prepareCopy({
    dataDirectory,
    sessionId,
    targetSessionId,
    providerSessionId,
    launch,
    assertCurrent
  }) {
    const native = launch.spec.command === ANTIGRAVITY_NATIVE_COMMAND
    const home = antigravityExecutionHome(homedir())
    const source = await existingSource({ dataDirectory, sessionId, providerSessionId, home })
    if (!source) {
      throw new Error('The saved Antigravity conversation is no longer available.')
    }
    if (
      !native &&
      (!targetSessionId ||
        source === antigravityNativeStore(home) ||
        launch.resume?.cursor?.startsWith('agy-slot:native:') ||
        existsSync(join(source, '.native-fork')))
    ) {
      throw new Error('Install native agy on this host to copy this Antigravity chat.')
    }
    const preferLegacy =
      source === antigravityLegacyStore(dataDirectory) ||
      launch.resume?.cursor?.startsWith('agy-slot:managed:') === true
    const login = await resolveAntigravityIsolatedLogin({
      dataDirectory,
      native,
      home,
      preferLegacy
    })
    if (!login) {
      throw new Error('Sign in to Antigravity on this host before copying this chat.')
    }
    const copy = await acpRunFolder(join(dataDirectory, 'acp-temp', 'antigravity-copy'))
    const nativeStore = antigravityNativeStore(home)
    const assertTerminalAccount = async () => {
      const current = await readAntigravityTerminalLogin(home)
      if (
        !current ||
        antigravityLoginFingerprint(current) !== antigravityLoginFingerprint(login.contents)
      ) {
        throw new Error(
          'Sign in to agy with the account this chat uses before opening its copy in a CLI.'
        )
      }
    }
    try {
      if (!targetSessionId) {
        await assertTerminalAccount()
      }
      if (
        !(await copyAntigravityConversation(source, copy.path, providerSessionId, assertCurrent))
      ) {
        throw new Error('The saved Antigravity conversation is no longer available.')
      }
      assertCurrent()
      const child = await openChatHome({
        dataDirectory,
        native,
        env: launch.env,
        args: launch.args,
        slot: copy.path,
        login
      })
      return {
        ...child,
        finalize: async (id) => {
          const target = targetSessionId
            ? antigravityConversationSlot(dataDirectory, targetSessionId)
            : nativeStore
          if (targetSessionId) {
            await ensureAntigravityPrivateDirectory(target)
          } else {
            await assertTerminalAccount()
          }
          if (targetSessionId && native) {
            await writeFile(join(target, '.native-fork'), '', { mode: 0o600 })
          }
          if (!(await copyAntigravityConversation(copy.path, target, id, assertCurrent))) {
            throw new Error('Antigravity did not save the copied conversation.')
          }
        },
        cleanup: async () => {
          try {
            await child.cleanup()
          } finally {
            await copy.remove()
          }
        }
      }
    } catch (error) {
      await copy.remove()
      throw error
    }
  },
  deleteCopy({ dataDirectory, targetSessionId, providerSessionId }) {
    if (targetSessionId) {
      return deleteAntigravityConversationSlot(dataDirectory, targetSessionId).then(() => true)
    }
    return deleteAntigravityConversation(
      antigravityNativeStore(antigravityExecutionHome(homedir())),
      providerSessionId
    )
  }
}

export async function deleteAntigravityConversationSlot(
  dataDirectory: string,
  sessionId: string
): Promise<void> {
  await rm(antigravityConversationSlot(dataDirectory, sessionId), { recursive: true, force: true })
}
