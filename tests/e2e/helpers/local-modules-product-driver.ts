import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { runProcess } from '@quirky/process-host'
import type { BaseWindow, MessageBoxOptions } from 'electron'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type {} from '../../../src/preload/api-types'
import type { LocalModuleSnapshot } from '../../../src/shared/local-modules/artifacts'
import { LocalModuleResultSchema } from '../../../src/shared/local-modules/cli-transport'
import type {
  LocalModuleCommand,
  LocalModuleResult,
  LocalModuleStatus
} from '../../../src/shared/local-modules/control'

const cliSuccess = z.object({ ok: z.literal(true), result: LocalModuleResultSchema })

export type LocalModulesProductDriver = {
  command(input: LocalModuleCommand): Promise<LocalModuleResult>
  status(): Promise<LocalModuleStatus>
  snapshot(): Promise<LocalModuleSnapshot>
  cli(args: string[], cwd?: string): Promise<LocalModuleResult>
}

type ApprovalRequest = { message: string; detail?: string }

export type RestoreLocalModuleApproval = () => Promise<ApprovalRequest[]>

/** Drive the installed app using only its shipped CLI and the real preload bridge. */
export async function createLocalModulesProductDriver(
  app: ElectronApplication,
  page: Page
): Promise<LocalModulesProductDriver> {
  const profile = await app.evaluate(({ app: electronApp }) => ({
    isPackaged: electronApp.isPackaged,
    executable: process.execPath,
    home: electronApp.getPath('home'),
    userData: electronApp.getPath('userData')
  }))
  if (!profile.isPackaged) {
    throw new Error('Local modules product proof requires an installed Quirky app')
  }
  const program = join(dirname(profile.executable), '../Resources/bin/quirky')
  const command = (input: LocalModuleCommand): Promise<LocalModuleResult> =>
    page.evaluate((request) => {
      const api = window.api.localModules
      if (typeof api?.command !== 'function') {
        throw new Error('Missing local modules preload bridge')
      }
      return api.command(request)
    }, input)

  return {
    command,
    async status(): Promise<LocalModuleStatus> {
      return (await command({ action: 'status' })).status
    },
    snapshot: () =>
      page.evaluate(() => {
        const api = window.api.localModules
        if (typeof api?.snapshot !== 'function') {
          throw new Error('Missing local modules preload bridge')
        }
        return api.snapshot()
      }),
    async cli(args: string[], cwd?: string): Promise<LocalModuleResult> {
      const result = await runProcess({
        program,
        args: ['dev', ...args, '--json'],
        cwd,
        env: {
          ...process.env,
          HOME: profile.home,
          QUIRKY_USER_DATA_PATH: profile.userData
        },
        timeoutMs: 30_000
      })
      if (result.code !== 0) {
        throw new Error(
          `quirky dev ${args.join(' ')} exited ${result.code}: ${result.stdout} ${result.stderr}`
        )
      }
      const envelope: unknown = JSON.parse(result.stdout)
      return cliSuccess.parse(envelope).result
    }
  }
}

/** Simulate the user's response to the native trust dialog, not a grant or app state change. */
export async function stubLocalModuleApproval(
  app: ElectronApplication
): Promise<RestoreLocalModuleApproval> {
  const controller = await app.evaluateHandle(({ dialog }) => {
    const original = dialog.showMessageBox
    const requests: ApprovalRequest[] = []
    dialog.showMessageBox = (...args: [MessageBoxOptions] | [BaseWindow, MessageBoxOptions]) => {
      const options = args.length === 1 ? args[0] : args[1]
      if (options.title !== 'Approve Local Module Source') {
        return args.length === 1 ? original(args[0]) : original(args[0], args[1])
      }
      if (
        options.buttons?.[0] !== 'Cancel' ||
        options.buttons[1] !== 'Approve Source' ||
        options.defaultId !== 0 ||
        options.cancelId !== 0
      ) {
        throw new Error('Local module source approval must default to Cancel')
      }
      requests.push({ message: options.message, detail: options.detail })
      return Promise.resolve({ response: 1, checkboxChecked: false })
    }
    return {
      restore() {
        dialog.showMessageBox = original
        return requests
      }
    }
  })
  return async () => {
    try {
      return await controller.evaluate((stub) => stub.restore())
    } finally {
      await controller.dispose()
    }
  }
}
