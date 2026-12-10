import { ipcRenderer } from 'electron'
import { LOCAL_ARTIFACT_CHANNELS, type LocalArtifactsApi } from '../../shared/local-artifacts'

export const localArtifactsApi: LocalArtifactsApi = {
  list: () => ipcRenderer.invoke(LOCAL_ARTIFACT_CHANNELS.list),
  reveal: (artifact) => ipcRenderer.invoke(LOCAL_ARTIFACT_CHANNELS.reveal, artifact),
  openFolder: () => ipcRenderer.invoke(LOCAL_ARTIFACT_CHANNELS.openFolder),
  trash: (artifacts) => ipcRenderer.invoke(LOCAL_ARTIFACT_CHANNELS.trash, artifacts)
}
