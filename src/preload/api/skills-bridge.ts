import { ipcRenderer } from 'electron'
import type {
  GuardedSkillUpdateOffer,
  GuardedSkillUpdateResult,
  SkillFreshnessInventory,
  SkillUpdateRun,
  SkillUpdateStartOptions,
  SkillUpdateStartResult
} from '../../shared/skill-freshness'
import type { PreloadApi } from '../api-types'

export const skillsApi = {
  freshnessInventory: (): Promise<SkillFreshnessInventory> =>
    ipcRenderer.invoke('skills:freshnessInventory'),
  applyGuardedUpdates: (
    offers: readonly GuardedSkillUpdateOffer[]
  ): Promise<GuardedSkillUpdateResult[]> =>
    ipcRenderer.invoke('skills:applyGuardedUpdates', offers),
  startUpdateRun: (
    names: string[],
    options?: SkillUpdateStartOptions
  ): Promise<SkillUpdateStartResult> => ipcRenderer.invoke('skills:startUpdateRun', names, options),
  cancelUpdateRun: (): Promise<void> => ipcRenderer.invoke('skills:cancelUpdateRun'),
  acknowledgeUpdateRun: (): Promise<void> => ipcRenderer.invoke('skills:acknowledgeUpdateRun'),
  getUpdateRun: (): Promise<SkillUpdateRun> => ipcRenderer.invoke('skills:getUpdateRun'),
  // this machine's runtime is this build, so it always serves the delete methods
  deleteSupported: (): Promise<boolean> => Promise.resolve(true),
  onUpdateRun: (callback: (run: SkillUpdateRun) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, run: SkillUpdateRun): void => callback(run)
    ipcRenderer.on('skills:updateRun', listener)
    return () => ipcRenderer.removeListener('skills:updateRun', listener)
  }
} satisfies PreloadApi['skills']
