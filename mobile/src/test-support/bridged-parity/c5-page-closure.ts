import { C1_PAGE_CLOSURE } from './c1-page-closure'
import type { PageClosurePins } from './page-closure'

/**
 * Goldens recorded inside the C5 (agent history) page closure, pinned by id, measured from the
 * `.web.tsx` entry. C1's families are inherited verbatim because C2's rule disagrees with some of
 * them; the rule decides only the five AI Vault families C5 adds.
 */
export const C5_PAGE_CLOSURE: PageClosurePins = {
  ...C1_PAGE_CLOSURE,
  'aiVault.history': {
    'aivault-history-scan-fulfilled': 'identical',
    'aivault-history-scan-unsupported': 'identical',
    'aivault-history-scan-worktrees-late': 'identical',
    'matrix-aivault.history-aivault.listsessions-1': 'result-absent-settlement',
    'matrix-aivault.history-status.get-1': 'result-absent-settlement'
  },
  'aiVault.history-screen': {
    'aivault-history-screen-listed': 'identical',
    'aivault-history-screen-worktrees': 'identical',
    'matrix-aivault.history-screen-platform-status': 'result-absent-settlement',
    'matrix-aivault.history-screen-status.get-2': 'result-absent-settlement',
    'matrix-aivault.history-screen-worktree.ps-1': 'result-absent-settlement'
  },
  'aiVault.resume-launch': {
    'aivault-resume-launch-create-refused': 'identical',
    'aivault-resume-launch-invalid-tab': 'identical',
    'aivault-resume-launch-locked': 'identical',
    'aivault-resume-launch-sent': 'identical',
    'matrix-aivault.resume-launch-session.tabs.createterminal-1': 'result-absent-settlement',
    'matrix-aivault.resume-launch-terminal.send-1': 'result-absent-settlement'
  },
  'aiVault.resume-preparation': {
    'aivault-resume-prepare-refused': 'identical',
    'aivault-resume-prepare-repin': 'identical',
    'aivault-resume-prepare-skipped': 'identical',
    'aivault-resume-prepare-unavailable': 'identical',
    'matrix-aivault.resume-preparation-aivault.preparesessionresume-1': 'result-absent-settlement'
  },
  'settings.resume-metadata': {
    'matrix-settings.resume-metadata-folderworkspace.list-1': 'result-absent-settlement',
    'matrix-settings.resume-metadata-projectgroup.list-1': 'result-absent-settlement',
    'matrix-settings.resume-metadata-repo.list-1': 'result-absent-settlement',
    'matrix-settings.resume-metadata-settings.get-1': 'result-absent-settlement',
    'matrix-settings.resume-metadata-worktree.ps-1': 'result-absent-settlement',
    'schedules-settings-resume-metadata-fulfilled': 'identical',
    'settings-resume-metadata-fulfilled': 'identical',
    'settings-resume-metadata-refuse-after-data': 'identical',
    'settings-resume-metadata-refused': 'identical',
    'settings-resume-metadata-transport-error': 'identical'
  }
}
