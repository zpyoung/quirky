import { createContext, useContext, useMemo, type CSSProperties } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { resolveNativeChatAppearanceSettings } from '../../../../shared/native-chat-appearance-settings'
import { resolveConfiguredTerminalColors } from '../../../../shared/terminal-theme-selection'
import { isTerminalBackgroundLight } from '../../../../shared/terminal-title-contrast'
import { buildFontFamily } from '@/lib/monospace-font-family'
import { getSystemPrefersDark } from '@/lib/terminal-theme'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { useSystemPrefersDark } from '../terminal-pane/use-system-prefers-dark'

/** The class that opens the chat appearance scope in `main.css`. */
export const CHAT_APPEARANCE_CLASS = 'native-chat-appearance'

export type ChatAppearanceStyle = CSSProperties &
  Record<`--${string}`, string> & {
    '--chat-font-size': string
    '--chat-ui-font-size': string
    '--chat-code-font-size': string
    '--chat-content-max-width': string
  }

type ChatAppearanceInputs = ReturnType<typeof selectChatAppearanceInputs>

/** Only the settings the chat's look reads, so other settings never re-render the chat. */
export function selectChatAppearanceInputs(settings: Partial<GlobalSettings> | null | undefined) {
  const matching = settings?.nativeChatAppearance?.matchTerminalInterface === true
  return {
    theme: settings?.theme,
    terminalThemeDark: settings?.terminalThemeDark,
    terminalThemeLight: settings?.terminalThemeLight,
    terminalUseSeparateLightTheme: settings?.terminalUseSeparateLightTheme,
    terminalCustomThemes: matching ? settings?.terminalCustomThemes : undefined,
    terminalColorOverrides: matching ? settings?.terminalColorOverrides : undefined,
    terminalFontFamily: settings?.terminalFontFamily,
    terminalFontSize: matching ? settings?.terminalFontSize : undefined,
    nativeChatAppearance: settings?.nativeChatAppearance
  }
}

/** The body text mix for a Contrast setting: 100 keeps the scheme's default. */
export function chatContrastMix(contrast: number, light: boolean): number {
  const value = Number.isFinite(contrast) ? Math.min(150, Math.max(50, contrast)) : 100
  return light
    ? Math.min(100, Math.max(55, 82 + (value - 100) * 0.36))
    : Math.min(100, Math.max(50, 78 + (value - 100) * 0.44))
}

/**
 * The variables the chat root sets from the Chat appearance settings: text and code size, column
 * width and contrast, or, with terminal matching, the terminal's font, size and palette. Every
 * transcript and composer rule reads these, so one root drives the whole chat.
 */
export function chatAppearanceStyle(
  inputs: ChatAppearanceInputs,
  systemPrefersDark = getSystemPrefersDark()
): ChatAppearanceStyle {
  const appearance = resolveNativeChatAppearanceSettings(inputs.nativeChatAppearance)
  const matching = appearance.matchTerminalInterface
  const terminalFontSize = inputs.terminalFontSize ?? 14
  const fontSize = matching ? terminalFontSize : appearance.fontSize
  const codeFontSize = matching ? terminalFontSize : appearance.codeFontSize
  // message text may follow the terminal (10-24); labels and spacing stay in the chat's 12-20
  const uiFontSize = Math.max(12, Math.min(20, fontSize))
  const font = buildFontFamily(inputs.terminalFontFamily ?? '')
  const style: ChatAppearanceStyle = {
    '--chat-font-size': `${fontSize}px`,
    '--chat-ui-font-size': `${uiFontSize}px`,
    '--chat-code-font-size': `${codeFontSize}px`,
    '--chat-content-max-width':
      appearance.width === 'full' ? 'none' : appearance.width === 'wide' ? '60rem' : '46rem',
    '--chat-code-font-family': font
  }
  let light = inputs.theme === 'light' || (inputs.theme === 'system' && !systemPrefersDark)
  if (matching) {
    const colors = resolveConfiguredTerminalColors(
      {
        theme: inputs.theme ?? 'dark',
        terminalThemeDark: inputs.terminalThemeDark ?? '',
        terminalThemeLight: inputs.terminalThemeLight ?? '',
        terminalUseSeparateLightTheme: inputs.terminalUseSeparateLightTheme ?? false,
        terminalCustomThemes: inputs.terminalCustomThemes,
        terminalColorOverrides: inputs.terminalColorOverrides
      },
      systemPrefersDark
    )
    const themed = colors.background && colors.foreground ? colors : null
    const background = themed?.background ?? '#0c0d0f'
    const foreground = themed?.foreground ?? '#eceef2'
    light = isTerminalBackgroundLight(background)
    style.colorScheme = light ? 'light' : 'dark'
    // ghost controls inherit a color, so remapping the token alone leaves the app's color in place
    style.color = 'var(--foreground)'
    Object.assign(style, {
      '--chat-font-family': font,
      '--background': 'var(--chat-canvas)',
      '--foreground': 'var(--chat-foreground-strong)',
      '--muted-foreground': 'var(--chat-source-muted-foreground)',
      '--accent': 'color-mix(in srgb, var(--chat-source-foreground) 9%, var(--chat-canvas))',
      '--muted': 'color-mix(in srgb, var(--chat-source-foreground) 7%, var(--chat-canvas))',
      '--popover': 'color-mix(in srgb, var(--chat-source-foreground) 4%, var(--chat-canvas))',
      '--popover-foreground': 'var(--chat-foreground-strong)',
      '--accent-foreground': 'var(--chat-foreground-strong)',
      '--border': 'color-mix(in srgb, var(--chat-source-foreground) 7%, var(--chat-canvas))',
      '--input': 'color-mix(in srgb, var(--chat-source-foreground) 7%, var(--chat-canvas))',
      '--card': 'color-mix(in srgb, var(--chat-source-foreground) 4%, var(--chat-canvas))',
      '--card-foreground': 'var(--chat-foreground-strong)',
      '--primary': 'var(--chat-foreground-strong)',
      '--primary-foreground': 'var(--chat-canvas)',
      '--secondary': 'var(--muted)',
      '--secondary-foreground': 'var(--chat-foreground-strong)',
      '--ring': 'color-mix(in srgb, var(--chat-source-foreground) 44%, var(--chat-canvas))',
      '--chat-source-background': background,
      '--chat-source-foreground': foreground,
      '--chat-source-muted-foreground':
        'color-mix(in srgb, var(--chat-source-foreground) 62%, var(--chat-canvas))',
      '--chat-canvas-mix': '0%',
      '--chat-faint-mix': light ? '100%' : '83%',
      '--chat-user-border-mix': light ? '7%' : '6%',
      '--chat-code-mix': light ? '2%' : '3.5%',
      '--chat-code-base': light ? 'var(--chat-canvas)' : 'transparent',
      '--chat-inline-code-mix': light ? '4%' : '6%',
      '--chat-inline-code-base': light ? 'var(--chat-canvas)' : 'transparent',
      '--chat-inline-code-border-mix': light ? '9%' : '8%',
      '--chat-composer-mix': light ? '0%' : '4%',
      '--chat-composer-base': light ? 'var(--chat-canvas)' : 'transparent',
      '--chat-composer-border-mix': light ? '11%' : '9%'
    })
  }
  const bodyMix = matching ? 100 : chatContrastMix(appearance.contrast, light)
  style['--chat-foreground-mix'] = `${bodyMix}%`
  style['--chat-strong-mix'] = `${Math.min(100, bodyMix + (light ? 10 : 12))}%`
  return style
}

/** The live chat's appearance style from the saved settings, recomputed only when they change. */
export function useChatAppearanceStyle(): ChatAppearanceStyle {
  const inputs = useAppStore(useShallow((state) => selectChatAppearanceInputs(state.settings)))
  const systemPrefersDark = useSystemPrefersDark()
  return useMemo(() => chatAppearanceStyle(inputs, systemPrefersDark), [inputs, systemPrefersDark])
}

/** The scope a chat's portaled content (dialogs, menus) re-opens, so it reads as the chat does. */
export const ChatAppearanceContext = createContext<ChatAppearanceStyle | null>(null)

/** What re-opens the chat's appearance scope on an element. */
export type ChatAppearanceScopeProps = {
  className: string | undefined
  style: ChatAppearanceStyle | undefined
  'data-native-chat-scheme': string | undefined
}

/**
 * Props that re-open the chat's appearance scope on a portaled surface itself (a menu, popover,
 * sheet or dialog), so its padding, text and palette follow the chat rather than the app. Outside
 * a chat they carry only `className`.
 */
export function useChatAppearanceScopeProps(className?: string): ChatAppearanceScopeProps {
  const style = useContext(ChatAppearanceContext)
  return {
    className: style ? cn(CHAT_APPEARANCE_CLASS, className) : className,
    style: style ?? undefined,
    'data-native-chat-scheme': style?.colorScheme
  }
}

/** A block that re-opens the chat's appearance scope inside portaled content, so a dialog's body
 *  reads at the chat's text size and palette; outside a chat it is a plain block. */
export function ChatAppearanceScope({
  children,
  className
}: {
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return <div {...useChatAppearanceScopeProps(className)}>{children}</div>
}
