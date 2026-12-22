import type { MountAdapter } from '../recording-scenario'
import { mountFixture } from '../recorder-fixture-shape'
import type { operationModuleLoader } from '../operation-module-loader'
import { recordedOutcomeOrFailure } from '../recorded-sender'

const WORKTREE = 'workspace-1'
/** The shared-home layout `isLegacySharedCodexHome` matches; anything else returns before sending. */
const LEGACY_CODEX_HOME = '/hosts/codex-runtime-home/home'

/** The legacy-Codex repin, then the create/send pair for the resume command. */
export function aiVaultResumeMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'aiVault.resume-preparation': ({ client }) => {
      const prepare = modules.load<typeof import('../../../session/ai-vault-resume-preparation')>(
        'mobile/src/session/ai-vault-resume-preparation.ts'
      ).prepareMobileAiVaultSessionResume
      return recordedOutcomeOrFailure('prepared', 'unprepared', (args, name) =>
        prepare(
          client,
          mountFixture<Parameters<typeof prepare>[1]>({
            // `claude` never reaches the wire: the preparation is Codex-only and returns first.
            agent: name === 'claude' ? 'claude' : 'codex',
            filePath: '/sessions/rollout.jsonl',
            codexHome: LEGACY_CODEX_HOME,
            executionHostId: 'local'
          })
        )
      )
    },
    'aiVault.resume-launch': ({ client }) => {
      const resume = modules.load<typeof import('../../../session/ai-vault-resume-launch')>(
        'mobile/src/session/ai-vault-resume-launch.ts'
      ).resumeAiVaultSessionInTerminal
      return recordedOutcomeOrFailure('launched', 'unlaunched', (args, name) =>
        resume(
          client,
          WORKTREE,
          mountFixture<Parameters<typeof resume>[2]>({
            command: 'codex resume rollout',
            // The bare arm drops every optional launch field, which changes the create params.
            ...(name === 'bare'
              ? {}
              : {
                  env: { QUIRKY_RESUME: '1' },
                  envToDelete: ['CODEX_HOME'],
                  launchAgent: 'codex',
                  clientMutationId: 'resume-mutation-1'
                })
          })
        )
      )
    }
  }
}
