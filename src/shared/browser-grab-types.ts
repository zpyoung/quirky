// ---------------------------------------------------------------------------
// Browser Context Grab — shared types
//
// These types define the contract between main, preload, and renderer for the
// browser grab feature. The payload shape follows the design doc's extracted
// content model, including redaction and budget constraints.
// ---------------------------------------------------------------------------

import type { BrowserDomNavDirection } from './browser-dom-navigation'

/** Page-level metadata captured at selection time. */
export type BrowserGrabPageContext = {
  sanitizedUrl: string
  title: string
  viewportWidth: number
  viewportHeight: number
  scrollX: number
  scrollY: number
  devicePixelRatio: number
  capturedAt: string
  selectionId?: string
}

/** Accessibility metadata for the selected element. */
export type BrowserGrabAccessibility = {
  role: string | null
  accessibleName: string | null
  ariaLabel: string | null
  ariaLabelledBy: string | null
}

/** Curated subset of computed styles. */
export type BrowserGrabComputedStyles = {
  display: string
  position: string
  width: string
  height: string
  margin: string
  padding: string
  color: string
  backgroundColor: string
  border: string
  borderRadius: string
  fontFamily: string
  fontSize: string
  fontWeight: string
  lineHeight: string
  textAlign: string
  zIndex: string
}

/** Viewport-relative or page-relative rectangle in CSS pixels. */
export type BrowserGrabRect = {
  x: number
  y: number
  width: number
  height: number
}

/** The selected element's extracted data. */
export type BrowserGrabTarget = {
  tagName: string
  selector: string
  elementPath?: string
  fullPath?: string
  cssClasses?: string
  nearbyElements?: string[]
  selectedText?: string | null
  isFixed?: boolean
  reactComponents?: string | null
  sourceFile?: string | null
  textSnippet: string
  htmlSnippet: string
  attributes: Record<string, string>
  accessibility: BrowserGrabAccessibility
  rectViewport: BrowserGrabRect
  rectPage: BrowserGrabRect
  computedStyles: BrowserGrabComputedStyles
}

/** Screenshot attachment — always PNG, either a data URL or a temp file path. */
export type BrowserGrabScreenshot = {
  mimeType: 'image/png'
  dataUrl: string
  width: number
  height: number
}

/** The full payload extracted from a browser grab selection. */
export type BrowserGrabPayload = {
  page: BrowserGrabPageContext
  target: BrowserGrabTarget
  nearbyText: string[]
  ancestorPath: string[]
  screenshot: BrowserGrabScreenshot | null
}

/** Persisted annotation payloads keep DOM context but drop transient screenshots. */
export type BrowserAnnotationPayload = Omit<BrowserGrabPayload, 'screenshot'> & {
  screenshot: null
}

// ---------------------------------------------------------------------------
// Grab operation lifecycle
// ---------------------------------------------------------------------------

export type GrabIntent = 'copy' | 'annotate'

export type BrowserGrabActionKey = 'c' | 's'
export type BrowserAnnotateToolKey = 'a' | 'g' | 'd'
export type BrowserGuestToolKey = BrowserGrabActionKey | BrowserAnnotateToolKey

export type BrowserGrabActionShortcutArgs = {
  browserPageId: string
  key: BrowserGuestToolKey | BrowserDomNavDirection | 'cut' | 'alt-down' | 'alt-up'
}

export function isBrowserGrabActionKey(key: string): key is BrowserGrabActionKey {
  return key === 'c' || key === 's'
}

export function isBrowserGuestToolKey(key: string): key is BrowserGuestToolKey {
  return isBrowserGrabActionKey(key) || key === 'a' || key === 'g' || key === 'd'
}

export function browserGuestToolKeyFromEvent({
  code,
  key
}: {
  code?: string
  key: string
}): string {
  // Preserve the typed letter on Latin layouts; use the physical position on other scripts.
  if (!/^\p{L}$/u.test(key)) {
    return ''
  }
  if (/\p{Script=Latin}/u.test(key)) {
    return key.toLowerCase()
  }
  return code && /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : ''
}

/** Why a grab operation was cancelled before the user selected an element. */
export type BrowserGrabCancelReason = 'user' | 'tab-inactive' | 'navigation' | 'evicted' | 'timeout'

/** Discriminated union for the result of a single grab operation. */
export type BrowserGrabResult =
  | { opId: string; kind: 'selected'; payload: BrowserGrabPayload; additive?: boolean }
  | { opId: string; kind: 'context-selected'; payload: BrowserGrabPayload }
  | { opId: string; kind: 'cancelled'; reason: BrowserGrabCancelReason }
  | { opId: string; kind: 'error'; reason: string }

// ---------------------------------------------------------------------------
// IPC argument and result types
// ---------------------------------------------------------------------------

export type BrowserSetGrabModeArgs = {
  browserPageId: string
  enabled: boolean
  requestId?: string
  paletteKeys?: boolean
}

/** Why a grab IPC call was rejected before the operation could start. */
export type BrowserGrabRejectReason =
  | 'not-ready'
  | 'not-authorized'
  | 'already-active'
  | 'injection-failed'

export type BrowserSetGrabModeResult =
  | { ok: true; clean?: boolean }
  | { ok: false; reason: BrowserGrabRejectReason }

export type BrowserGrabLabelAvoidArea = BrowserGrabRect & {
  frameWidth: number
  frameHeight: number
}

export type BrowserSetGrabLabelAvoidAreaArgs = {
  browserPageId: string
  area: BrowserGrabLabelAvoidArea | null
}

export function parseGrabLabelAvoidArea(
  value: unknown
): BrowserGrabLabelAvoidArea | null | undefined {
  if (value === null) {
    return null
  }
  if (
    !value ||
    typeof value !== 'object' ||
    !(
      'x' in value &&
      'y' in value &&
      'width' in value &&
      'height' in value &&
      'frameWidth' in value &&
      'frameHeight' in value
    )
  ) {
    return undefined
  }
  const { x, y, width, height, frameWidth, frameHeight } = value
  const bounded = (n: unknown): n is number => typeof n === 'number' && Math.abs(n) <= 100_000
  return bounded(x) &&
    bounded(y) &&
    bounded(width) &&
    bounded(height) &&
    width >= 0 &&
    height >= 0 &&
    bounded(frameWidth) &&
    bounded(frameHeight) &&
    frameWidth > 0 &&
    frameHeight > 0
    ? { x, y, width, height, frameWidth, frameHeight }
    : undefined
}

export type BrowserGrabPickedElementPresentArgs = {
  browserPageId: string
  selectionId: string
  interactive?: boolean
}

export type BrowserAwaitGrabSelectionArgs = {
  browserPageId: string
  opId: string
  requestId?: string
}

export type BrowserCancelGrabArgs = {
  browserPageId: string
  requestId?: string
}

export type BrowserCaptureSelectionScreenshotArgs = {
  browserPageId: string
  rect: BrowserGrabRect
  selectionId?: string
}

export type BrowserCaptureSelectionScreenshotResult =
  | { ok: true; screenshot: BrowserGrabScreenshot }
  | { ok: false; reason: string }

export type BrowserExtractHoverArgs = {
  browserPageId: string
}

export type BrowserExtractHoverResult =
  | { ok: true; payload: BrowserGrabPayload }
  | { ok: false; reason: string }

export type BrowserNavigateGrabArgs = {
  browserPageId: string
  direction: BrowserDomNavDirection
}

export type BrowserNavigateGrabResult =
  | { ok: true; payload: BrowserGrabPayload }
  | { ok: false; reason: string }

export type BrowserAnnotationIntent = 'fix' | 'change' | 'question' | 'approve'

export type BrowserAnnotationPriority = 'blocking' | 'important' | 'suggestion'

export type BrowserPageAnnotation = {
  id: string
  browserPageId: string
  comment: string
  intent: BrowserAnnotationIntent
  priority: BrowserAnnotationPriority
  createdAt: string
  payload: BrowserAnnotationPayload
  additionalPayloads?: BrowserAnnotationPayload[]
  /** Pasted images, saved on the worktree's host like a terminal image paste. */
  imagePaths?: string[]
}

// ---------------------------------------------------------------------------
// Payload budgets — enforced in both guest and main
// ---------------------------------------------------------------------------

export const GRAB_BUDGET = {
  textSnippetMaxLength: 200,
  nearbyTextEntryMaxLength: 200,
  nearbyTextMaxEntries: 10,
  htmlSnippetMaxLength: 4096,
  ancestorPathMaxEntries: 10,
  nearbyElementsMaxEntries: 6,
  nearbyElementMaxLength: 160,
  selectorMaxLength: 700,
  pathMaxLength: 900,
  cssClassesMaxLength: 500,
  selectedTextMaxLength: 500,
  sourceFileMaxLength: 500,
  reactComponentsMaxLength: 500,
  annotationCommentMaxLength: 2000,
  annotationsMaxPerPage: 20,
  maxSelectedElements: 32,
  /** Hard byte budget for screenshot PNG data URL before we omit the screenshot. */
  screenshotMaxBytes: 2 * 1024 * 1024
} as const

export function isBrowserAnnotationPageFull(annotationCount: number): boolean {
  return annotationCount >= GRAB_BUDGET.annotationsMaxPerPage
}

// ---------------------------------------------------------------------------
// Attribute allowlist for safe preview
// ---------------------------------------------------------------------------

/** Only these attribute names are included in the payload by default. */
export const GRAB_SAFE_ATTRIBUTE_NAMES = new Set([
  'id',
  'class',
  'name',
  'type',
  'role',
  'href',
  'src',
  'alt',
  'title',
  'placeholder',
  'for',
  'action',
  'method'
])

/** Attribute names matching aria-* are always included. */
export function isAriaAttribute(name: string): boolean {
  return name.startsWith('aria-')
}

/**
 * Patterns in attribute values that indicate secrets — these values get
 * redacted. Why tighter patterns than broad words like 'code' or 'state':
 * those match normal CSS class names (e.g. 'source-code', 'stateful') and
 * would visibly degrade extraction quality on most real-world sites. The
 * intent is to catch OAuth callback params and credential-like values.
 */
export const GRAB_SECRET_PATTERNS = [
  'access_token',
  'auth_token',
  'api_key',
  'apikey',
  'client_secret',
  'oauth_state',
  'x-amz-',
  'session_id',
  'sessionid',
  'csrf',
  'secret',
  'password',
  'passwd'
]
