import { toast } from 'sonner'
import type { BrowserCookieImportSummary } from '../../../shared/browser-workspace-types'
import { isHandledWireDiscriminant } from '../../../shared/handled-wire-discriminant'
import { translate } from '@/i18n/i18n'
import { parseExecutionHostId } from '../../../shared/execution-host'

type CookieImportWarning = NonNullable<BrowserCookieImportSummary['warning']>
type CookieImportWarningCode = CookieImportWarning['code']
type UndecryptableReason = Extract<CookieImportWarning, { code: 'cookies-undecryptable' }>['reason']

// Why: the summary is cast, not decoded, on the way off the runtime RPC wire, so a newer host can
// send a code/reason this build has never heard of. The Record keys are the union itself, so a new
// member fails typecheck here instead of silently falling out of the switch (#14683 follow-up).
const HANDLED_WARNING_CODES: Record<CookieImportWarningCode, true> = {
  'cookies-undecryptable': true
}

const HANDLED_UNDECRYPTABLE_REASONS: Record<UndecryptableReason, true> = {
  'app-bound-encryption': true,
  'linux-keyring-unavailable': true,
  unknown: true
}

function formatCookieImportWarning(warning: CookieImportWarning): string {
  const code: unknown = warning.code
  if (!isHandledWireDiscriminant(code, HANDLED_WARNING_CODES)) {
    return translate(
      'auto.lib.browser.cookie.import.toast.unrecognizedWarning',
      'The cookie import finished with a warning this version of Quirky does not recognize. Update Quirky to see the details, then check this profile before relying on its cookies.'
    )
  }
  switch (warning.code) {
    case 'cookies-undecryptable': {
      const reason: unknown = warning.reason
      if (!isHandledWireDiscriminant(reason, HANDLED_UNDECRYPTABLE_REASONS)) {
        return translate(
          'auto.lib.browser.cookie.import.toast.undecryptableUnrecognizedReason',
          '{{value0}} cookies could not be decrypted and were skipped for a reason this version of Quirky does not recognize. Update Quirky to see the details, then try the import again.',
          { value0: warning.failedCookies }
        )
      }
      switch (warning.reason) {
        case 'app-bound-encryption':
          return warning.otherFailedCookies
            ? translate(
                'auto.lib.browser.cookie.import.toast.undecryptableAppBoundMixed',
                "Quirky cannot decrypt {{value0}} of this browser's cookies because they use app-bound encryption; {{value1}} more could not be decrypted for another reason. You can import cookies from a file using “From File…”.",
                { value0: warning.failedCookies, value1: warning.otherFailedCookies }
              )
            : translate(
                'auto.lib.browser.cookie.import.toast.undecryptableAppBound',
                "Quirky cannot decrypt {{value0}} of this browser's cookies because they use app-bound encryption. You can import cookies from a file using “From File…”.",
                { value0: warning.failedCookies }
              )
        case 'linux-keyring-unavailable':
          return warning.otherFailedCookies
            ? translate(
                'auto.lib.browser.cookie.import.toast.undecryptableKeyringMixed',
                '{{value0}} cookies could not be decrypted because the system keyring was unavailable; {{value1}} more could not be decrypted for another reason. Unlock your login keyring (or install a Secret Service provider such as gnome-keyring) and import again.',
                { value0: warning.failedCookies, value1: warning.otherFailedCookies }
              )
            : translate(
                'auto.lib.browser.cookie.import.toast.undecryptableKeyring',
                '{{value0}} cookies could not be decrypted because the system keyring was unavailable. Unlock your login keyring (or install a Secret Service provider such as gnome-keyring) and import again.',
                { value0: warning.failedCookies }
              )
        case 'unknown':
          return translate(
            'auto.lib.browser.cookie.import.toast.undecryptableUnknown',
            '{{value0}} cookies could not be decrypted and were skipped. Close the source browser completely and try the import again.',
            { value0: warning.failedCookies }
          )
      }
    }
  }
}

// Why: structurally matches BrowserCookieImportExecutionResult so call sites pass the store
// result straight through. 'client' = this desktop ran the import; 'remote' = the paired runtime.
export type BrowserCookieImportExecution = {
  executionHostId?: string
  executionHostLabel: string
  executionMachine: 'client' | 'remote'
  executionRemoteEnvironment: boolean
}

// Why: for a remote environment the same Import control silently runs on either machine, so the
// success toast must say where the cookies were read and stored. Local imports need no location.
function isSshPageImport(execution: BrowserCookieImportExecution): boolean {
  return parseExecutionHostId(execution.executionHostId)?.kind === 'ssh'
}

function cookieImportLocationDescription(execution: BrowserCookieImportExecution): string | null {
  if (!execution.executionRemoteEnvironment) {
    return null
  }
  // Why: an SSH page's jar belongs to its host, not to one workspace.
  if (isSshPageImport(execution)) {
    return translate('browser.cookieImport.sshPage.stored', 'Stored in the browser for {{host}}.', {
      host: execution.executionHostLabel
    })
  }
  return execution.executionMachine === 'client'
    ? translate(
        'auto.lib.browser.cookie.import.toast.locationClientHosted',
        'Read from this device and stored here for the {{value0}} workspace.',
        { value0: execution.executionHostLabel }
      )
    : translate(
        'auto.lib.browser.cookie.import.toast.locationRemoteHost',
        'Read from browsers on {{value0}} and stored there.',
        { value0: execution.executionHostLabel }
      )
}

function googleCookiesSkippedMessage(execution: BrowserCookieImportExecution): string {
  // Why: the sign-in must happen in the jar the import populated — the named workspace for a
  // remote environment, any Quirky browser locally. Client-hosted pages render on this desktop, so
  // say that or the instruction reads as "go to the other machine".
  return isSshPageImport(execution)
    ? translate(
        'browser.cookieImport.sshPage.googleCookiesSkipped',
        'Google cookies were not imported. Open a page that browses through {{host}}, then sign into Google.',
        { host: execution.executionHostLabel }
      )
    : !execution.executionRemoteEnvironment
      ? translate(
          'auto.lib.browser.cookie.import.toast.googleCookiesSkippedLocal',
          'Google cookies were not imported. Open a browser in Quirky with this profile, then sign into Google.'
        )
      : execution.executionMachine === 'client'
        ? translate(
            'auto.lib.browser.cookie.import.toast.googleCookiesSkippedClientHosted',
            'Google cookies were not imported. Open a browser tab in the {{value0}} workspace with this profile — it opens on this device — then sign into Google.',
            { value0: execution.executionHostLabel }
          )
        : // Why: not the legacy googleCookiesSkipped key — reworded copy must not inherit the old
          // catalog entry, which i18next prefers over the inline default.
          translate(
            'auto.lib.browser.cookie.import.toast.googleCookiesSkippedRemoteWorkspace',
            'Google cookies were not imported. Open a browser tab in the {{value0}} workspace with this profile, then sign into Google.',
            { value0: execution.executionHostLabel }
          )
}

// Why (STA-4300): these cookies were skipped rather than downgraded to unpartitioned, so the import
// is lossy in a way the success count alone would hide.
function partitionSkippedImportMessage(summary: BrowserCookieImportSummary): string | null {
  if (!summary.partitionSkippedCookies) {
    return null
  }
  const breakdown = summary.partitionSkipBreakdown
  if (
    breakdown &&
    Number.isSafeInteger(summary.partitionSkippedCookies) &&
    Number.isSafeInteger(breakdown.unreadableCookies) &&
    breakdown.unreadableCookies > 0 &&
    Number.isSafeInteger(breakdown.preservedRelatedCookies) &&
    breakdown.preservedRelatedCookies >= 0 &&
    breakdown.unreadableCookies + breakdown.preservedRelatedCookies ===
      summary.partitionSkippedCookies
  ) {
    return translate(
      'auto.lib.browser.cookie.import.toast.partitionSkippedCounts',
      'Cookies with unreadable site partitions: {{value0}}. Related cookies also skipped: {{value1}}. Check these sites in this profile before signing in again.',
      { value0: breakdown.unreadableCookies, value1: breakdown.preservedRelatedCookies }
    )
  }
  return translate(
    'auto.lib.browser.cookie.import.toast.partitionSkipped',
    '{{value0}} cookies were not imported because their site-partition could not be read. Sign in to those sites again in Quirky.',
    { value0: summary.partitionSkippedCookies }
  )
}

// Why: a degraded import returns ok:true with a warning, so every call site must route it to a
// warning toast instead of reporting an unqualified success (#9355). One import is one toast:
// stacked toasts let a later warning hide the imported count.
export function emitBrowserCookieImportToast(
  summary: BrowserCookieImportSummary,
  successMessage: string,
  execution: BrowserCookieImportExecution
): void {
  const warning = summary.warning
  const warningNote = warning ? formatCookieImportWarning(warning) : null
  // An undecryptable profile that imported nothing must not lead with an "Imported 0 cookies" title.
  const warningIsTitle = warningNote !== null && summary.importedCookies === 0
  // Undecryptable cookies are part of skippedCookies, so the warning note replaces this count.
  const skipped = warning
    ? 0
    : Math.max(
        0,
        summary.skippedCookies -
          (summary.googleCookiesSkipped ?? 0) -
          (summary.partitionSkippedCookies ?? 0) -
          (summary.writeRejectedCookies ?? 0)
      )
  const skippedSuffix =
    skipped > 0
      ? ` ${translate('auto.lib.browser.cookie.import.toast.cookiesSkipped', '{{value0}} cookies skipped.', { value0: skipped })}`
      : ''
  const title = warningIsTitle ? warningNote : `${successMessage}${skippedSuffix}`
  const partitionNote = partitionSkippedImportMessage(summary)
  const googleNote = summary.googleCookiesSkipped ? googleCookiesSkippedMessage(execution) : null
  const notes = [
    cookieImportLocationDescription(execution),
    warningIsTitle ? null : warningNote,
    partitionNote,
    googleNote,
    summary.writeRejectedCookies
      ? translate(
          'browser.dataImport.writeRejected',
          'Cookies the browser rejected: {{rejected}}.',
          { rejected: summary.writeRejectedCookies }
        )
      : null
  ].filter((note): note is string => note !== null)
  // Google cookies are withheld by design, so on their own they leave the import a success.
  const show =
    warning || partitionNote || summary.writeRejectedCookies ? toast.warning : toast.success
  show(title, {
    ...(notes.length > 0
      ? { description: notes.join('\n'), classNames: { description: 'whitespace-pre-line' } }
      : {}),
    // Notes need longer than the default 4 s to read.
    duration:
      warning || partitionNote || googleNote || summary.writeRejectedCookies ? 12000 : undefined
  })
}
