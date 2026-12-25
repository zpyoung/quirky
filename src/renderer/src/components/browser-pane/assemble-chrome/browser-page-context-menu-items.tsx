import { Fragment } from 'react'
import { useAppStore } from '@/store'
import { isMac } from '@/app-shell/app-window-chrome'
import { translate } from '@/i18n/i18n'
import {
  buildSearchUrl,
  DEFAULT_SEARCH_ENGINE,
  normalizeBrowserNavigationUrl,
  normalizeExternalBrowserUrl,
  SEARCH_ENGINE_LABELS,
  type SearchEngine
} from '../../../../../shared/browser-url'
import { capturePageAddress } from '../../../../../shared/plugins/capture-draft'
import type { BrowserPageContextMenuState } from '../describe-page/browser-page-types'

// Programmatic focus in this menu also marks keyboard navigation.
export const BROWSER_PAGE_MENU_ITEM_CLASS =
  'relative flex w-full cursor-default items-center gap-2 rounded-sm px-2 py-0.5 text-xs leading-5 font-medium outline-none select-none hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground disabled:pointer-events-none disabled:opacity-50'

const SEARCH_LABEL_MAX_CHARS = 32

type MenuItem = { label: string; disabled?: boolean; run: () => void }

export type BrowserPageEditCommand =
  | 'undo'
  | 'redo'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'pasteAndMatchStyle'
  | 'selectAll'

export type BrowserPageContextMenuActions = {
  edit: (command: BrowserPageEditCommand) => void
  replaceMisspelling?: (word: string) => void
  addWordToDictionary?: (word: string) => void
  openInNewTab: (url: string, activate: boolean) => void
  openExternal: (url: string) => void
  saveImage?: (url: string) => void
  copyImage?: () => void
  inspect?: () => void
  /** One for each plugin that can save this page, with the selected text if there is any. */
  captures?: { label: string; run: (pageUrl: string, text: string) => void }[]
  goBack: () => void
  goForward: () => void
  reload: () => void
}

function searchLabelText(selection: string): string {
  const collapsed = selection.replace(/\s+/g, ' ').trim()
  return collapsed.length > SEARCH_LABEL_MAX_CHARS
    ? `${collapsed.slice(0, SEARCH_LABEL_MAX_CHARS - 1)}…`
    : collapsed
}

export type BrowserPageContextMenuItemsProps = {
  menu: BrowserPageContextMenuState
  canGoBack: boolean
  canGoForward: boolean
  actions: BrowserPageContextMenuActions
  onClose: () => void
  extensionItems?: { content: React.ReactNode; submenu: boolean }
}

/**
 * Chrome's page menu: what was clicked decides the sections (editable field, link, image,
 * selection), and the page's own Back/Forward/Reload only show when nothing specific was.
 */
function buildMenuSections({
  menu,
  canGoBack,
  canGoForward,
  actions,
  onClose,
  searchEngine
}: BrowserPageContextMenuItemsProps & { searchEngine: SearchEngine }): MenuItem[][] {
  const { editable, image, linkUrl, pageUrl } = menu
  const selectionText = menu.selectionText.trim() ? menu.selectionText : ''

  const item = (label: string, run: () => void, disabled = false): MenuItem => ({
    label,
    disabled,
    run: () => {
      run()
      onClose()
    }
  })
  // Why close first: closing hands focus back to the guest, which edit commands act on.
  const editItem = (
    label: string,
    command: BrowserPageEditCommand,
    enabled: boolean
  ): MenuItem => ({
    label,
    disabled: !enabled,
    run: () => {
      onClose()
      actions.edit(command)
    }
  })
  const externalItem = (label: string, url: string): MenuItem[] => {
    const target = normalizeExternalBrowserUrl(url)
    return target ? [item(label, () => actions.openExternal(target))] : []
  }
  const { replaceMisspelling, addWordToDictionary, saveImage, copyImage, inspect } = actions

  const captureItems =
    capturePageAddress(pageUrl) === null
      ? []
      : (actions.captures ?? []).map(({ label, run }) =>
          item(label, () => run(pageUrl, selectionText))
        )

  const sections: MenuItem[][] = []
  if (editable) {
    const { suggestions, misspelledWord } = editable.spelling
    sections.push([
      ...(replaceMisspelling
        ? suggestions.map((word) => item(word, () => replaceMisspelling(word)))
        : []),
      ...(misspelledWord && addWordToDictionary
        ? [
            item(
              translate(
                'auto.components.browser.pane.BrowserPane.addToDictionary',
                'Add to Dictionary'
              ),
              () => addWordToDictionary(misspelledWord)
            )
          ]
        : [])
    ])
    sections.push([
      editItem(
        translate('auto.components.browser.pane.BrowserPane.undo', 'Undo'),
        'undo',
        editable.canUndo
      ),
      editItem(
        translate('auto.components.browser.pane.BrowserPane.redo', 'Redo'),
        'redo',
        editable.canRedo
      )
    ])
    sections.push([
      editItem(
        translate('auto.components.browser.pane.BrowserPane.cut', 'Cut'),
        'cut',
        editable.canCut
      ),
      editItem(
        translate('auto.components.browser.pane.BrowserPane.2a4c4b8e1f', 'Copy'),
        'copy',
        editable.canCopy
      ),
      editItem(
        translate('auto.components.browser.pane.BrowserPane.paste', 'Paste'),
        'paste',
        editable.canPaste
      ),
      editItem(
        isMac
          ? translate(
              'auto.components.browser.pane.BrowserPane.pasteAndMatchStyle',
              'Paste and Match Style'
            )
          : translate(
              'auto.components.browser.pane.BrowserPane.pasteAsPlainText',
              'Paste as Plain Text'
            ),
        'pasteAndMatchStyle',
        editable.canPaste
      ),
      editItem(
        translate('auto.components.browser.pane.BrowserPane.selectAll', 'Select All'),
        'selectAll',
        editable.canSelectAll
      )
    ])
  }
  if (linkUrl) {
    sections.push([
      item(
        translate(
          'auto.components.browser.pane.BrowserPane.b5b87d6cbb',
          'Open Link In Quirky Browser'
        ),
        () => actions.openInNewTab(linkUrl, false)
      ),
      ...externalItem(
        translate(
          'auto.components.browser.pane.BrowserPane.8ce4f6b12e',
          'Open Link In Default Browser'
        ),
        linkUrl
      ),
      item(
        translate('auto.components.browser.pane.BrowserPane.efb0e8f7f3', 'Copy Link Address'),
        () => void window.api.ui.writeClipboardText(linkUrl)
      )
    ])
  }
  if (image) {
    // Why: data: and blob: images can't be loaded as a tab of their own, so only Open needs a navigable URL.
    const openableImageUrl = normalizeBrowserNavigationUrl(image.url)
    sections.push([
      ...(openableImageUrl
        ? [
            item(
              translate(
                'auto.components.browser.pane.BrowserPane.openImageInNewTab',
                'Open Image in New Tab'
              ),
              () => actions.openInNewTab(openableImageUrl, false)
            )
          ]
        : []),
      ...(saveImage
        ? [
            item(
              translate('auto.components.browser.pane.BrowserPane.saveImage', 'Save Image'),
              () => saveImage(image.url)
            )
          ]
        : []),
      ...(copyImage
        ? [
            item(
              translate('auto.components.browser.pane.BrowserPane.copyImage', 'Copy Image'),
              copyImage,
              !image.canCopy
            )
          ]
        : []),
      item(
        translate(
          'auto.components.browser.pane.BrowserPane.copyImageAddress',
          'Copy Image Address'
        ),
        () => void window.api.ui.writeClipboardText(image.url)
      )
    ])
  }
  if (selectionText) {
    sections.push([
      // Why: an editable field's Copy is already in its edit section.
      ...(editable
        ? []
        : [
            // Why: copy the native selection directly, bypassing pages that suppress copy via oncopy handlers.
            item(
              translate('auto.components.browser.pane.BrowserPane.2a4c4b8e1f', 'Copy'),
              () => void window.api.ui.writeClipboardText(selectionText)
            )
          ]),
      item(
        translate(
          'auto.components.browser.pane.BrowserPane.searchSelection',
          'Search {{value0}} for “{{value1}}”',
          {
            value0: SEARCH_ENGINE_LABELS[searchEngine],
            value1: searchLabelText(selectionText)
          }
        ),
        () => {
          const { browserKagiSessionLink } = useAppStore.getState()
          const url = buildSearchUrl(selectionText.trim(), searchEngine, {
            kagiSessionLink: browserKagiSessionLink
          })
          actions.openInNewTab(url, true)
        }
      ),
      ...(editable ? [] : captureItems)
    ])
  }
  if (!editable && !linkUrl && !image && !selectionText) {
    sections.push([
      item(
        translate('auto.components.browser.pane.BrowserPane.40edfa75cb', 'Back'),
        actions.goBack,
        !canGoBack
      ),
      item(
        translate('auto.components.browser.pane.BrowserPane.250a9b3e42', 'Forward'),
        actions.goForward,
        !canGoForward
      ),
      item(
        translate('auto.components.browser.pane.BrowserPane.0e080d820e', 'Reload'),
        actions.reload
      )
    ])
    sections.push([
      ...externalItem(
        translate(
          'auto.components.browser.pane.BrowserPane.f7ab83f7ed',
          'Open Page In Default Browser'
        ),
        pageUrl
      ),
      ...(pageUrl
        ? [
            item(
              translate('auto.components.browser.pane.BrowserPane.1b179ab561', 'Copy Page URL'),
              () => void window.api.ui.writeClipboardText(pageUrl)
            )
          ]
        : []),
      ...captureItems
    ])
  }
  if (inspect) {
    sections.push([
      item(translate('auto.components.browser.pane.BrowserPane.inspect', 'Inspect'), inspect)
    ])
  }

  return sections.filter((section) => section.length > 0)
}

export function BrowserPageContextMenuItems(
  props: BrowserPageContextMenuItemsProps
): React.JSX.Element {
  const searchEngine = useAppStore((s) => s.browserDefaultSearchEngine) ?? DEFAULT_SEARCH_ENGINE
  if (props.extensionItems?.submenu) {
    return <>{props.extensionItems.content}</>
  }
  const sections = buildMenuSections({ ...props, searchEngine })
  return (
    <>
      {sections.map((section, sectionIndex) => (
        <Fragment key={sectionIndex}>
          {sectionIndex > 0 ? <hr className="my-1 h-px border-0 bg-border/70" /> : null}
          {section.map((menuItem, itemIndex) => (
            <button
              key={itemIndex}
              role="menuitem"
              disabled={menuItem.disabled}
              className={BROWSER_PAGE_MENU_ITEM_CLASS}
              onClick={menuItem.run}
            >
              {menuItem.label}
            </button>
          ))}
        </Fragment>
      ))}
      {props.extensionItems?.content}
    </>
  )
}
