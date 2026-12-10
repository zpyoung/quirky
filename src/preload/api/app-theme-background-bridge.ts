import { ipcRenderer } from 'electron'
import {
  APP_THEME_BACKGROUND_CHANNELS as channels,
  type AppThemeBackgroundApi
} from '../../shared/app-theme-background'

export const appThemeBackgroundApi: AppThemeBackgroundApi = {
  hasImage: () => ipcRenderer.invoke(channels.hasImage),
  read: () => ipcRenderer.invoke(channels.read),
  choose: () => ipcRenderer.invoke(channels.choose),
  finishChoice: (id, decoded) => ipcRenderer.invoke(channels.finishChoice, id, decoded),
  remove: () => ipcRenderer.invoke(channels.remove),
  onChanged: (listener) => {
    const handle = (): void => listener()
    ipcRenderer.on(channels.changed, handle)
    return () => ipcRenderer.removeListener(channels.changed, handle)
  }
}
