import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Globe } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { findPage } from '@/store/slices/browser-page-records'
import { DEFAULT_SEARCH_ENGINE, type SearchEngine } from '../../../../../shared/browser-url'
import type { BrowserPageDocLocation } from '../../../../../shared/browser-workspace-types'
import { buildBrowserAddressBarSuggestions } from './browser-address-bar-suggestions'
import { useBrowserAddressBarInlineCompletion } from './use-browser-address-bar-inline-completion'
import { useBrowserAddressBarSwitchToTab } from './use-browser-address-bar-switch-to-tab'
import { useBrowserAddressBarEditHandoff } from './use-browser-address-bar-edit-handoff'
import { useBrowserAddressBarOverlay } from './browser-address-bar-expansion'
import {
  blurFocusedWebview,
  useBrowserAddressBarClickSelect
} from './use-browser-address-bar-click-select'
import { useBrowserAddressBarDismissal } from './use-browser-address-bar-dismissal'
import { useBrowserAddressBarEscape } from './use-browser-address-bar-escape'
import { useBrowserAddressBarSuggestionPreview } from './use-browser-address-bar-suggestion-preview'
import { useRemoveSuggestionRow } from './use-browser-address-bar-row-removal'
import { useBrowserAddressBarKeyDown } from './use-browser-address-bar-keydown'
import type { BrowserAddressBarEditSessionBinding } from './use-browser-address-bar-edit-session'
import BrowserAddressBarSuggestionList from './BrowserAddressBarSuggestionList'
import { BrowserLoadProgress } from './browser-load-progress'
import { toDisplayUrl } from '../describe-page/browser-page-url-display'
import BrowserHistoryDialog from '../history/BrowserHistoryDialog'

type BrowserAddressBarProps = {
  /** The page this bar edits; its worktree's other open pages are offered as "Switch to tab". */
  pageId: string
  value: string
  /** What Escape reverts an edit to; the page's own address when omitted. */
  committedValue?: string
  /** Where the last Escape goes once nothing is left to undo; the page itself by default. */
  onLeave?: () => void
  onChange: (value: string) => void
  onSubmit: () => void
  onNavigate: (url: string) => void
  /** Selecting a previewed-document suggestion; without it those rows fall back to onNavigate. */
  onOpenWorkspaceDoc?: (docLocation: BrowserPageDocLocation) => void
  inputRef: React.RefObject<HTMLInputElement | null>
  dismissSuggestionsRef?: React.MutableRefObject<(() => void) | null>
  /**
   * Set by panes React can swap out from under a live edit, so an unmount mid-typing is handed on
   * to whatever mounts next for the same page. Panes that never remount leave it off.
   */
  editSession?: BrowserAddressBarEditSessionBinding | null
  /** Replaces the leading globe (e.g. the SSH egress indicator). */
  leadingIcon?: React.ReactNode
  /** Page-state chips at the field's end; hidden while suggestions are open so typing gets the room. */
  trailing?: React.ReactNode
  loading?: boolean
  loadFailed?: boolean
}

export default function BrowserAddressBar({
  pageId,
  value,
  committedValue,
  onLeave,
  onChange,
  onSubmit,
  onNavigate,
  onOpenWorkspaceDoc,
  inputRef,
  dismissSuggestionsRef,
  editSession,
  leadingIcon,
  trailing,
  loading = false,
  loadFailed = false
}: BrowserAddressBarProps): React.ReactElement {
  const [open, setOpen] = useState(false)
  const [expandOnFocus, setExpandOnFocus] = useState(false)
  const listboxId = `browser-history-listbox-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`
  const [selectedValueOverride, setSelectedValueOverride] = useState<string | null>(null)
  const prePreviewValueRef = useRef<string | null>(null)
  // Why: while previewing a highlighted suggestion the input shows the full URL,
  // but suggestions must keep matching the original typed query.
  const autocompleteQuery = prePreviewValueRef.current ?? value
  const browserUrlHistory = useAppStore((s) => s.browserUrlHistory)
  const workspaceDocHistory = useAppStore((s) => s.workspaceDocHistory)
  const browserDefaultSearchEngine = useAppStore((s) => s.browserDefaultSearchEngine)
  const browserKagiSessionLink = useAppStore((s) => s.browserKagiSessionLink)
  const pageAddress = useAppStore((s) =>
    toDisplayUrl(findPage(s.browserPagesByWorkspace, pageId)?.url ?? '')
  )
  const closingRef = useRef(false)
  const addressBarClickSelect = useBrowserAddressBarClickSelect()
  const openedAtRef = useRef(0)
  const blurCloseTimerRef = useRef<number | null>(null)
  const closingResetTimerRef = useRef<number | null>(null)
  const slotRef = useRef<HTMLDivElement | null>(null)
  const overlay = useBrowserAddressBarOverlay(slotRef, expandOnFocus || open)

  const clearAddressBarTimers = useCallback((): void => {
    if (blurCloseTimerRef.current !== null) {
      window.clearTimeout(blurCloseTimerRef.current)
      blurCloseTimerRef.current = null
    }
    if (closingResetTimerRef.current !== null) {
      window.clearTimeout(closingResetTimerRef.current)
      closingResetTimerRef.current = null
    }
  }, [])

  const setAddressBarFormRef = useCallback(
    (node: HTMLFormElement | null) => {
      if (node === null) {
        clearAddressBarTimers()
      }
    },
    [clearAddressBarTimers]
  )

  const searchEngine: SearchEngine =
    (browserDefaultSearchEngine as SearchEngine | null) ?? DEFAULT_SEARCH_ENGINE

  const buildSuggestions = useCallback(
    (query: string, inline: true | string | null) =>
      buildBrowserAddressBarSuggestions({
        browserUrlHistory,
        workspaceDocHistory,
        kagiSessionLink: browserKagiSessionLink,
        searchEngine,
        value: query,
        inline
      }),
    [browserUrlHistory, workspaceDocHistory, searchEngine, browserKagiSessionLink]
  )
  const { inlineText, completeTyping, clearInline, showInline, acceptOnCaretMove } =
    useBrowserAddressBarInlineCompletion({ inputRef, value, buildSuggestions, prePreviewValueRef })
  useBrowserAddressBarEditHandoff({
    editSession,
    inputRef,
    prePreviewValueRef,
    openedAtRef,
    setSelectedValueOverride,
    setOpen,
    live: { value, open, inlineShown: inlineText !== null && value === inlineText }
  })
  const suggestions = useMemo(
    () => buildSuggestions(autocompleteQuery, inlineText),
    [buildSuggestions, autocompleteQuery, inlineText]
  )

  const { clearSuggestionPreview, selectSuggestionAtIndex, restoreTypedQuery } =
    useBrowserAddressBarSuggestionPreview({
      prePreviewValueRef,
      autocompleteQuery,
      suggestions,
      setSelectedValueOverride,
      onChange,
      clearInline,
      showInline
    })

  const dismissSuggestions = useCallback((): void => {
    if (blurCloseTimerRef.current !== null) {
      window.clearTimeout(blurCloseTimerRef.current)
      blurCloseTimerRef.current = null
    }
    restoreTypedQuery()
    setOpen(false)
    setExpandOnFocus(false)
  }, [restoreTypedQuery])

  const removeSuggestion = useRemoveSuggestionRow(restoreTypedQuery)

  const switchToTab = useBrowserAddressBarSwitchToTab({
    pageId,
    open,
    dismissSuggestions,
    onChange,
    onNavigate
  })

  const { handleEscapeKeyDown, noteTyped } = useBrowserAddressBarEscape({
    pageId,
    inputRef,
    value,
    committedValue: committedValue ?? pageAddress,
    open,
    previewing:
      prePreviewValueRef.current !== null && !(inlineText !== null && value === inlineText),
    restoreTypedQuery: () => {
      // Why: like Chrome's revert of an arrowed row, the row's Switch to tab button lets go too.
      switchToTab.clearFocus()
      restoreTypedQuery()
    },
    closeSuggestions: dismissSuggestions,
    onChange,
    onLeave
  })
  // Why nothing for an empty bar: row 0 always shows what Enter does, and there Enter does nothing.
  const selectedValue =
    selectedValueOverride &&
    suggestions.some((suggestion) => suggestion.url === selectedValueOverride)
      ? selectedValueOverride
      : autocompleteQuery.trim() === ''
        ? ''
        : (suggestions[0]?.url ?? '')
  const selectedRow = suggestions.find((suggestion) => suggestion.url === selectedValue)
  const switchFocused = switchToTab.focusedUrl === selectedValue

  const handleFocus = useCallback(() => {
    if (closingRef.current) {
      return
    }
    if (blurCloseTimerRef.current !== null) {
      window.clearTimeout(blurCloseTimerRef.current)
      blurCloseTimerRef.current = null
    }
    inputRef.current?.select()
    openedAtRef.current = Date.now()
    // Why: an empty bar is a blank tab, whose New Tab page already lists what the dropdown would.
    setExpandOnFocus(value === '')
    if (value !== '') {
      setOpen(true)
    }
  }, [inputRef, value])

  const handleBlur = useCallback(() => {
    setExpandOnFocus(false)
    // Why: delay close so that clicking a suggestion item registers before
    // the popover unmounts. Without this, onSelect never fires because the
    // mousedown on PopoverContent triggers input blur first.
    //
    // Why (grace window): BrowserPane's focusAddressBarNow() retries focus
    // across multiple animation frames to fight webview focus stealing. Each
    // cycle can cause a transient blur on the input. Without this guard the
    // popover opens on focus, immediately gets a blur, and closes ~150ms later
    // — producing the "flash then disappear" on first click.
    const elapsed = Date.now() - openedAtRef.current
    const grace = elapsed < 400
    if (blurCloseTimerRef.current !== null) {
      window.clearTimeout(blurCloseTimerRef.current)
    }
    blurCloseTimerRef.current = window.setTimeout(() => {
      blurCloseTimerRef.current = null
      if (grace && inputRef.current && document.activeElement === inputRef.current) {
        return
      }
      restoreTypedQuery()
      setOpen(false)
    }, 200)
  }, [inputRef, restoreTypedQuery])

  const handleSelect = useCallback(
    (url: string) => {
      closingRef.current = true
      setOpen(false)
      clearSuggestionPreview()
      noteTyped(null)
      // Why looked up by row: a workspace-doc suggestion opens on a fresh grant instead of
      // navigating; its url is the document's path, so even the fallback routes via detection.
      const docLocation = suggestions.find(
        (suggestion) => suggestion.url === url && suggestion.docLocation
      )?.docLocation
      if (docLocation && onOpenWorkspaceDoc) {
        onOpenWorkspaceDoc(docLocation)
      } else {
        onNavigate(url)
      }
      if (closingResetTimerRef.current !== null) {
        window.clearTimeout(closingResetTimerRef.current)
      }
      closingResetTimerRef.current = window.setTimeout(() => {
        closingResetTimerRef.current = null
        closingRef.current = false
      }, 100)
    },
    [clearSuggestionPreview, noteTyped, onNavigate, onOpenWorkspaceDoc, suggestions]
  )

  const submitTypedValue = useCallback((): void => {
    // Why: like Chrome, Enter on an empty bar does nothing rather than blanking the page.
    if (value.trim() === '') {
      return
    }
    setOpen(false)
    clearSuggestionPreview()
    noteTyped(null)
    onSubmit()
  }, [clearSuggestionPreview, noteTyped, onSubmit, value])

  const handleKeyDown = useBrowserAddressBarKeyDown({
    open,
    suggestions,
    selectedValue,
    selectedRow,
    switchFocused,
    prePreviewValueRef,
    handleEscapeKeyDown: (event) => {
      const handled = handleEscapeKeyDown(event)
      if (handled && !open) {
        setExpandOnFocus(false)
      }
      return handled
    },
    removeSuggestion,
    handleTabKey: switchToTab.handleTabKey,
    switchToTab: switchToTab.switchToTab,
    submitTypedValue,
    selectSuggestionAtIndex,
    restoreTypedQuery
  })

  useBrowserAddressBarDismissal(open || overlay, dismissSuggestions)

  useEffect(() => {
    if (!dismissSuggestionsRef) {
      return
    }
    dismissSuggestionsRef.current = dismissSuggestions
    return () => {
      dismissSuggestionsRef.current = null
    }
  }, [dismissSuggestions, dismissSuggestionsRef])

  const addressBarLabel = translate(
    'auto.components.browser.pane.browser.address.bar.placeholder',
    'Search or enter URL'
  )

  return (
    // Why: min-w-11 keeps the leading globe a real hit target once the toolbar
    // squeezes the bar away — without it neighbouring buttons overlap the only
    // affordance for reopening the URL field.
    // Why stretch: the toolbar row pins the address slot's height, and the bar must fill it rather
    // than size itself — otherwise it and the document chip drift apart again.
    <div ref={slotRef} className="flex min-w-11 flex-1 items-stretch">
      <Popover
        modal={false}
        open={open}
        onOpenChange={(next) => {
          // Why: Radix fires onOpenChange(false) when it detects an outside
          // interaction, but during the focus-retry loop the input may still
          // hold focus. Only allow programmatic closes (setOpen(false) from
          // our handlers) or genuine outside dismissals.
          if (!next && inputRef.current && document.activeElement === inputRef.current) {
            return
          }
          if (next) {
            setOpen(true)
          } else {
            dismissSuggestions()
          }
        }}
      >
        {/* Why anchor, not trigger: the form must not carry button semantics or toggle closed on click. */}
        <PopoverAnchor asChild>
          <form
            ref={setAddressBarFormRef}
            data-quirky-browser-address-bar-overlay={overlay ? 'true' : undefined}
            className={cn(
              'flex items-center gap-2 rounded-lg bg-muted px-2.5 transition-colors focus-within:bg-background focus-within:ring-[3px] focus-within:ring-ring/50',
              // Position against the toolbar row so the overlay spans it, not the squeezed slot.
              overlay
                ? 'absolute inset-x-2 top-1/2 z-30 h-8 -translate-y-1/2 bg-background shadow-floating'
                : 'relative min-w-0 flex-1'
            )}
            // Why: a press on padding or the leading icon must move focus off a focused guest at once.
            onMouseDown={(event) => {
              if (!open && document.activeElement === inputRef.current) {
                setExpandOnFocus(true)
              }
              if (event.target !== inputRef.current) {
                event.preventDefault()
                blurFocusedWebview()
                inputRef.current?.focus()
              }
            }}
            // Why: when squeezed the input is zero-width, so clicks land on the
            // form padding — forward them to the input so it expands and edits.
            onClick={() => inputRef.current?.focus()}
            onSubmit={(event) => {
              event.preventDefault()
              submitTypedValue()
            }}
          >
            {leadingIcon ?? <Globe className="size-4 shrink-0 text-muted-foreground" />}
            <Input
              ref={inputRef}
              value={value}
              placeholder={addressBarLabel}
              aria-label={addressBarLabel}
              onFocus={handleFocus}
              onMouseDown={addressBarClickSelect.onMouseDown}
              onClick={addressBarClickSelect.onClick}
              onBlur={handleBlur}
              onKeyDown={handleKeyDown}
              onSelect={acceptOnCaretMove}
              data-quirky-browser-address-bar="true"
              className="h-auto border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              onChange={(event) => {
                const nextValue = event.target.value
                // Why: typing creates a new suggestion list, so keyboard selection
                // should return to the derived top match instead of a stale row.
                // Clearing preview state here also prevents stale hover/selection
                // from repopulating the input after Cmd+A → Delete.
                prePreviewValueRef.current = null
                setSelectedValueOverride(null)
                switchToTab.clearFocus()
                // Why: like Chrome, typing after Escape brings the suggestions back.
                setOpen(true)
                const completed = completeTyping(event, nextValue)
                if (completed !== null) {
                  prePreviewValueRef.current = nextValue
                }
                noteTyped(nextValue)
                onChange(completed ?? nextValue)
              }}
              role="combobox"
              aria-expanded={open}
              aria-controls={open && suggestions.length > 0 ? listboxId : undefined}
              aria-autocomplete="list"
            />
            {trailing && !open ? (
              // Why: the form focuses its input (and toggles suggestions) on any click inside it.
              <span
                className="flex shrink-0 items-center gap-0.5"
                onClick={(event) => event.stopPropagation()}
              >
                {trailing}
              </span>
            ) : null}
            <BrowserLoadProgress loading={loading} failed={loadFailed} />
          </form>
        </PopoverAnchor>
        {suggestions.length > 0 && (
          <PopoverContent
            align="start"
            sideOffset={4}
            className="w-[var(--radix-popover-trigger-width)] p-0"
            onOpenAutoFocus={(e) => {
              // Why: prevent the popover from stealing focus away from the
              // address bar input. The user is still typing; the popover is
              // an overlay of suggestions, not a focus target.
              e.preventDefault()
            }}
          >
            <BrowserAddressBarSuggestionList
              listboxId={listboxId}
              suggestions={suggestions}
              selectedValue={selectedValue}
              onSelectedValueChange={setSelectedValueOverride}
              onSelect={handleSelect}
              hasSwitchTarget={switchToTab.hasSwitchTarget}
              switchFocusedUrl={switchFocused ? selectedValue : null}
              onSwitchToTab={switchToTab.switchToTab}
              onRemove={removeSuggestion}
            />
          </PopoverContent>
        )}
      </Popover>
      <BrowserHistoryDialog
        pageId={pageId}
        onNavigate={onNavigate}
        onOpenWorkspaceDoc={onOpenWorkspaceDoc}
      />
    </div>
  )
}
