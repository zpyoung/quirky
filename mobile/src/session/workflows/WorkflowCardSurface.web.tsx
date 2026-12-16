import { Fragment, useMemo } from 'react'
import { WorkflowPanelFrame } from '../../../../src/shared/plugins/workflow-panel-frame'
import { panelGroups } from '../../../../src/shared/plugins/workflow-panel'
import { useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useMobilePaletteKey } from '../../theme/use-mobile-color-scheme'
import { mobilePluginPanelTheme } from '../mobile-native-chat-visual-theme'
import type { WorkflowCardSurfaceProps } from './WorkflowCardSurface'

export function canRenderWorkflowPanels(): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  const { protocol, hostname } = window.location
  const webOrigin = protocol === 'https:' || protocol === 'http:'
  // The installed shell forbids scripts in srcdoc.
  if (!webOrigin || hostname.endsWith('.quirky-mobile-web.invalid')) {
    return false
  }
  const frame = window.document.createElement('iframe')
  return 'sandbox' in frame && 'srcdoc' in frame
}

function PanelSurface({
  snapshot,
  surface,
  blocks,
  progress,
  values,
  busy,
  onUpdate,
  onAct,
  renderNative
}: WorkflowCardSurfaceProps) {
  const language = useMobileUiLocale()
  const paletteKey = useMobilePaletteKey()
  const theme = useMemo(() => mobilePluginPanelTheme(), [paletteKey])
  const groups = useMemo(() => panelGroups(blocks), [blocks])
  if (!groups.length) {
    return renderNative(blocks, progress)
  }
  return groups.map((group, index) => {
    const groupProgress = index === 0 ? progress : undefined
    const fallback = renderNative(group.blocks, groupProgress)
    const key = group.blocks[0]?.id
    return group.panel ? (
      <WorkflowPanelFrame
        key={key}
        snapshot={snapshot}
        surface={surface}
        blocks={group.blocks}
        progress={groupProgress}
        values={values}
        busy={busy}
        language={language}
        theme={theme}
        onUpdate={onUpdate}
        onAct={onAct}
        fallback={fallback}
      />
    ) : (
      <Fragment key={key}>{fallback}</Fragment>
    )
  })
}

export function WorkflowCardSurface(props: WorkflowCardSurfaceProps) {
  if (!props.snapshot.active || !props.snapshot.panel) {
    return props.renderNative(props.blocks, props.progress)
  }
  return <PanelSurface {...props} />
}
