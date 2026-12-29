export const QUIRKYD_ENTRY_POINT = 'src/main/quirkyd/main.ts'
export const QUIRKYD_LAUNCHER_ENTRY_POINT = 'src/main/quirkyd/launcher.ts'
export const QUIRKYD_CHILD_ENTRY_POINTS = {
  pluginHost: 'src/main/plugins/plugin-host-entry.ts',
  pluginWorkflow: 'src/main/plugins/plugin-workflow-entry.ts',
  watcher: 'src/main/ipc/parcel-watcher-process-entry.ts',
  daemon: 'src/main/daemon/daemon-entry.ts',
  writer: 'src/main/persistence/profile-state/profile-state-writer-worker-entry.ts',
  backup: 'src/main/persistence/profile-state/profile-state-backup-worker-entry.ts',
  foreignSqliteReader: 'src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts',
  keyedJsonCacheWorker: 'src/main/sqlite/keyed-json-row-cache-worker-entry.ts',
  portScanCommandWorker: 'src/main/ports/port-scan-command-worker-entry.ts',
  sessionScanner: 'src/main/ai-vault/session-scanner-service-entry.ts',
  languageServer: 'src/main/language-navigation/language-server-entry.ts',
  workerThreadChildProcess:
    'src/main/worker-thread-child-process/worker-thread-child-process-entry.ts',
  claudeProfileSetup: 'src/main/claude-accounts/claude-profile-setup-worker-entry.ts',
  sttWorker: 'src/main/speech/stt-worker.ts',
  workspaceSpaceScanWorker: 'src/main/workspace-space-scan-worker-entry.ts'
}
