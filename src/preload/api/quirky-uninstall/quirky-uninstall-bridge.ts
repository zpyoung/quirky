import { ipcRenderer } from 'electron'
import type {
  QuirkyUninstallFinishAction,
  QuirkyUninstallPlan,
  QuirkyUninstallRunStepArgs
} from '../../../shared/uninstall/quirky-uninstall-types'
import type { PreloadApi } from '../../api-types'

export const quirkyUninstallApi = {
  getPlan: (): Promise<QuirkyUninstallPlan> => ipcRenderer.invoke('quirkyUninstall:getPlan'),
  runStep: (args: QuirkyUninstallRunStepArgs): Promise<QuirkyUninstallPlan> =>
    ipcRenderer.invoke('quirkyUninstall:runStep', args),
  finish: (action: QuirkyUninstallFinishAction): Promise<void> =>
    ipcRenderer.invoke('quirkyUninstall:finish', action)
} satisfies PreloadApi['quirkyUninstall']
