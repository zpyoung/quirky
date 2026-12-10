export const APP_THEME_BACKGROUND_CHANNELS = {
  hasImage: 'appThemeBackground:hasImage',
  read: 'appThemeBackground:read',
  choose: 'appThemeBackground:choose',
  finishChoice: 'appThemeBackground:finishChoice',
  remove: 'appThemeBackground:remove',
  changed: 'appThemeBackground:changed'
} as const

export const APP_THEME_BACKGROUND_LIMITS = {
  maxBytes: 2 * 1024 * 1024,
  minWidth: 640,
  minHeight: 360
} as const

export type AppThemeBackgroundImage = {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  base64: string
}

export type AppThemeBackgroundChoice =
  | { status: 'canceled' | 'invalid-image' }
  | { status: 'selected'; id: string; image: AppThemeBackgroundImage }

export type AppThemeBackgroundApi = {
  hasImage: () => Promise<boolean>
  read: () => Promise<AppThemeBackgroundImage | null>
  choose: () => Promise<AppThemeBackgroundChoice>
  finishChoice: (id: string, decoded: boolean) => Promise<void>
  remove: () => Promise<void>
  onChanged: (listener: () => void) => () => void
}
