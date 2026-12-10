import { useMemo } from 'react'
import { parseExecutionHostId } from '../../../src/shared/execution-host'
import { NativeVerbError, useNativeVerbs } from '../mobile-web-shell/bridge/use-native-verbs'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { PdfOpenRefusedError } from '../platform/pdf-opener-contract'

export function useMobileFileHandoff() {
  const verbs = useNativeVerbs()
  const host = parseExecutionHostId(useWorkspaceExecutionHost())
  const executionHost = host?.kind === 'runtime' ? host.id : undefined
  return useMemo(
    () =>
      verbs.canHandOffFile
        ? {
            open: async (
              { worktreeId, relativePath }: { worktreeId: string; relativePath: string },
              action: 'open' | 'share' = 'open'
            ) => {
              try {
                await verbs.handOffFile({
                  action,
                  worktreeId,
                  relativePath,
                  ...(executionHost ? { executionHost } : {})
                })
              } catch (error) {
                if (
                  error instanceof NativeVerbError &&
                  error.reason === 'native_pdf_host_outdated'
                ) {
                  throw new PdfOpenRefusedError(
                    'Update Quirky where this workspace runs to download files.'
                  )
                }
                throw new Error(
                  action === 'share'
                    ? 'Unable to share this file.'
                    : 'Unable to open this document.'
                )
              }
            },
            cancel: () => {
              void verbs.cancelFileHandoff().catch(() => {})
            }
          }
        : null,
    [executionHost, verbs]
  )
}
