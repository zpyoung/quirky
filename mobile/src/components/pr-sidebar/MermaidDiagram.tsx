import { memo, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Maximize2 } from 'lucide-react-native'
import { svgMarkupDataUri } from '../../../../src/shared/svg-document'
import { MobileNativeChatImageViewer } from '../../session/MobileNativeChatImageViewer'
import { colors, radii, spacing, typography } from '../../theme/mobile-theme'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { mermaidDiagramConfig } from './mermaid-diagram-config'
import { loadPageMermaid } from './mermaid-page-engine'

export type MermaidDiagramProps = {
  source: string
  base: number
  /** This diagram's own expand-to-viewer button; off when a wrapper owns full-size expansion. */
  expandable?: boolean
}

/**
 * The same diagram, drawn by mermaid in this document.
 *
 * Mermaid is a browser library, so the engine is an `import()`, and there is no second content
 * process to sandbox in. The fence is mermaid's own `securityLevel: 'strict'`, which runs the
 * serialized SVG through DOMPurify before handing it back — a `<script>`, an `on*` attribute or a
 * `javascript:` href in a diagram label reaches this document as nothing at all. That is measured
 * in `config/scripts/mobile-web-app-mermaid-render.test.mjs`, in both engines, against a hostile
 * fixture. The source is a JS string argument, not text spliced into an inline `<script>`, so it
 * needs no escaping.
 *
 * The import is inside the effect, so a session with no diagram in it evaluates none of the engine
 * (ruling 28). It reaches the engine through `mermaid-page-engine.ts`, which loads one pre-bundled
 * artifact rather than the package: importing the package here emitted 103 scripts, all of them
 * already inside the generation the phone downloaded.
 */
export const MermaidDiagram = memo(function MermaidDiagram({
  source,
  base,
  expandable = true
}: MermaidDiagramProps) {
  const colorScheme = useMobileColorScheme()
  const hostRef = useRef<View>(null)
  // The source that failed, rather than a flag: a flag would need clearing from the effect that
  // renders the next one, and a render the component has already failed is the only thing the
  // fallback is about.
  const [failedSource, setFailedSource] = useState<string | null>(null)
  const [rendered, setRendered] = useState<{ source: string; svg: string } | null>(null)
  const [zoom, setZoom] = useState<{ source: string; uri: string } | null>(null)
  // mermaid writes `#<id>` into the stylesheet it puts inside the SVG, so this has to be a CSS
  // identifier. React spells its own `_R_0_`; the strip is for a React that changes that.
  const suffix = useId().replace(/[^\w-]/g, '')
  const id = `quirky-mermaid-${suffix}`
  const failed = Platform.OS !== 'web' || failedSource === source

  useEffect(() => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web renders View as a div and forwards the ref to it; this module only ever runs in that build.
    const host = hostRef.current as unknown as HTMLElement | null
    if (!host) {
      return
    }
    let disposed = false
    void (async () => {
      try {
        const mermaid = await loadPageMermaid()
        mermaid.initialize(mermaidDiagramConfig(colorScheme))
        const { svg } = await mermaid.render(id, source)
        if (disposed) {
          return
        }
        // Already sanitized: `securityLevel: 'strict'` is what makes this string safe to parse,
        // and mermaid is the only thing that can sanitize its own serialization.
        host.innerHTML = svg
        setRendered({ source, svg })
      } catch {
        if (!disposed) {
          setFailedSource(source)
        }
      }
    })()
    return () => {
      disposed = true
      // React owns this element, not what mermaid put inside it, so nothing else clears the
      // previous diagram when the source changes.
      host.replaceChildren()
    }
  }, [colorScheme, id, source])

  if (failed) {
    return (
      <MermaidFrame>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.fallbackScroll}
          testID="mermaid-diagram-source"
        >
          <Text style={[styles.fallbackText, { fontSize: base - 1 }]}>{source}</Text>
        </ScrollView>
      </MermaidFrame>
    )
  }

  return (
    <MermaidFrame>
      <View ref={hostRef} style={styles.host} />
      {expandable && rendered?.source === source ? (
        <Pressable
          style={styles.expand}
          accessibilityRole="button"
          accessibilityLabel="Expand diagram"
          onPress={() => {
            setZoom({ source, uri: svgMarkupDataUri(rendered.svg) })
          }}
        >
          <Maximize2 size={16} color={colors.textSecondary} />
        </Pressable>
      ) : null}
      {expandable && zoom?.source === source ? (
        <MobileNativeChatImageViewer
          uri={zoom.uri}
          label="Mermaid diagram"
          closeLabel="Close diagram"
          onClose={() => setZoom(null)}
        />
      ) : null}
    </MermaidFrame>
  )
})

/** The frame and label, so a diagram and its fallback sit in the same box. */
function MermaidFrame({ children }: { children: ReactNode }) {
  useMobileColorScheme()
  return (
    <View style={styles.frame} testID="mermaid-diagram">
      <View style={styles.label}>
        <Text style={styles.labelText}>mermaid</Text>
      </View>
      {children}
    </View>
  )
}

// No rule reaches the SVG: mermaid emits it with `width="100%"` and its own natural `max-width`.
const styles = themedStyleSheet(() => ({
  frame: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.row,
    marginBottom: spacing.sm,
    overflow: 'hidden',
    backgroundColor: colors.bgRaised
  },
  label: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  labelText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontFamily: typography.monoFamily
  },
  host: { padding: spacing.sm },
  expand: {
    alignSelf: 'flex-end',
    minWidth: 36,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  fallbackScroll: { padding: spacing.sm },
  fallbackText: { color: colors.textPrimary, fontFamily: typography.monoFamily }
}))
