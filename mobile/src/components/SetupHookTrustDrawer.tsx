import { BottomDrawer } from './BottomDrawer'
import { SetupHookTrustContent, type SetupTrustPrompt } from './SetupHookTrustContent'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

export type { SetupTrustPrompt } from './SetupHookTrustContent'

type Props = {
  visible: boolean
  prompt: SetupTrustPrompt | null
  busy: boolean
  onTrustVersion: () => void
  onAlwaysTrust: () => void
  onDontRun: () => void
  onClose: () => void
}

// The repo-owned quirky.yaml setup-hook trust prompt, shown before a workspace
// create that would run an untrusted setup script. Extracted from NewWorktreeModal
// to keep that file focused; the async persist/create logic stays with the caller.
export function SetupHookTrustDrawer({
  visible,
  prompt,
  busy,
  onTrustVersion,
  onAlwaysTrust,
  onDontRun,
  onClose
}: Props) {
  useMobileColorScheme()
  return (
    <BottomDrawer visible={visible && prompt != null} onClose={onClose}>
      {prompt ? (
        <SetupHookTrustContent
          prompt={prompt}
          busy={busy}
          onTrustVersion={onTrustVersion}
          onAlwaysTrust={onAlwaysTrust}
          onDontRun={onDontRun}
        />
      ) : null}
    </BottomDrawer>
  )
}
