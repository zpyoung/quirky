import type {
  BrowserClientHostCookieImportArgs,
  BrowserCookieImportResult,
  BrowserHistoryEntry,
  BrowserProfileCookieImportArgs
} from './browser-workspace-types'

export type BrowserDataImportCategories = { history: boolean; cookies: boolean }

export type BrowserDataImportSource = {
  browserFamily: string
  browserProfile: string
}

export type BrowserDataImportProfile = {
  name: string
  directory: string
  categories: BrowserDataImportCategories
}

export type BrowserDataImportBrowser = {
  family: string
  label: string
  profiles: BrowserDataImportProfile[]
}

export type BrowserHistoryImportResult =
  | { ok: true; entries: BrowserHistoryEntry[]; skippedCount: number }
  | { ok: false; reason: 'encryption' | 'missing' | 'locked' | 'permission-denied' | 'error' }

export type BrowserDataImportRequest = BrowserDataImportSource & {
  categories: BrowserDataImportCategories
  destination:
    | BrowserProfileCookieImportArgs
    | Omit<BrowserClientHostCookieImportArgs, 'browserPageId'>
}

export type BrowserDataImportResult =
  | { ok: true; history?: BrowserHistoryImportResult; cookies?: BrowserCookieImportResult }
  | { ok: false; reason: string }
