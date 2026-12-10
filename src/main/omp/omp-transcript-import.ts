import { homedir } from 'node:os'
import { resolveOmpSessionsDir } from '../ai-vault/omp-session-root'
import { directoryTranscriptImport } from '../native-chat/structured-agent-cli-conversations'
import { findOmpSessionByCwd } from './omp-session-cwd-lookup'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import { readTranscriptHeadCwd } from '../ai-vault/session-scope-cwd'
import { admitTranscriptPath } from '../native-chat/transcript-path-admission'
import { assertAdoptedSourceIdentity } from '../native-chat/agent-session-journal/adopted-transcript-source'

function sessionsRoot(accountHomePath: string, launchEnv: NodeJS.ProcessEnv) {
  return resolveOmpSessionsDir({
    env: { ...launchEnv, PI_CODING_AGENT_DIR: accountHomePath },
    homeDir: (process.platform === 'win32' ? launchEnv.USERPROFILE : launchEnv.HOME) || homedir()
  })
}

export const OMP_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath, launchEnv }) => sessionsRoot(accountHomePath, launchEnv),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [selectedAccountHomePath],
  // Where OMP itself keeps the account's sessions, which is not always under it (XDG_DATA_HOME).
  async findTranscript({
    providerSessionId,
    store,
    launchEnv,
    workspaceCwd,
    allowSubfolder,
    strictErrors
  }) {
    const exact = await findOmpSessionByCwd({
      sessionsDir: store,
      sessionId: providerSessionId,
      cwd: workspaceCwd,
      homeDir: (process.platform === 'win32' ? launchEnv.USERPROFILE : launchEnv.HOME) || homedir(),
      env: launchEnv,
      strictErrors
    })
    if (exact || !allowSubfolder) {
      return exact
    }
    const candidate = await resolveSessionFilePath('omp', providerSessionId, {
      ompSessionsDir: store,
      strictErrors
    })
    const admitted = candidate && (await admitTranscriptPath(store, candidate))
    if (!admitted) {
      return null
    }
    const cwd = await readTranscriptHeadCwd(admitted, {
      cwdOf: (record) =>
        record.type === 'session' && record.id === providerSessionId ? record.cwd : undefined
    })
    await assertAdoptedSourceIdentity(
      { providerSessionId, workspaceCwd, allowSubfolder: true },
      { sessionId: cwd ? providerSessionId : null, cwd }
    )
    return admitted.path
  }
})
