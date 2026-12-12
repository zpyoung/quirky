import type { Components, CustomRenderer, StreamdownProps } from 'streamdown'
import type { NativeChatChipTarget } from '../../../../../shared/native-chat-chip-scan'

/** A chip target other than a path; paths resolve and open through `resolveFiles` and `openFile`. */
export type ChatMarkdownChipTarget = Exclude<NativeChatChipTarget, { kind: 'path' }>

/** What a caller supplies so file paths and workspace images can resolve. Absent means no chips and no local images. */
export type ChatMarkdownAssets = {
  /** Maps each candidate path as written to `{ line? }`, or null when the file does not exist in the workspace. A candidate left out could not be checked and is asked again later. */
  resolveFiles(candidates: string[]): Promise<Record<string, { line?: number } | null>>
  /** Maps each image `src` as written to a displayable url, or null when it cannot be shown. Paths resolve inside the workspace only. */
  resolveImages(srcs: string[]): Promise<Record<string, string | null>>
  /** Opens a resolved path in the editor; `path` is the candidate as written, relative to the workspace root. `column` only counts beside `line`. */
  openFile(path: string, line?: number, column?: number): void
  /**
   * Maps each issue, pull request and commit target, keyed by `nativeChatChipKey`, to true when it
   * exists and can open from this chat. False, missing, ambiguous and inaccessible all stay text; a
   * target left out could not be checked, stays text for now and is asked again later. Absent means
   * only path chips.
   */
  resolveChips?(targets: ChatMarkdownChipTarget[]): Promise<Record<string, boolean>>
  /** Opens a target `resolveChips` reported true for. */
  openChip?(target: ChatMarkdownChipTarget): void
}

/** What a caller adds for one extra kind of block: parser plugins, the component that draws it, and what sanitize must let through. */
export type ChatMarkdownExtension = {
  remarkPlugins: NonNullable<StreamdownProps['remarkPlugins']>
  components: Partial<Components>
  sanitize: { tagNames: string[]; attributes: Record<string, string[]> }
}

export type ChatMarkdownProps = {
  text: string
  streaming?: boolean
  /** The caller decides how an http(s) link opens. The renderer never navigates. */
  onOpenLink(href: string): void
  assets?: ChatMarkdownAssets
  remarkPlugins?: NonNullable<StreamdownProps['remarkPlugins']>
  components?: Partial<Components>
  renderers?: CustomRenderer[]
  extension?: ChatMarkdownExtension
  className?: string
}

/** What a fence renderer receives, the same shape Streamdown hands a custom renderer. */
export type FenceProps = {
  code: string
  isIncomplete: boolean
  language: string
  meta?: string | undefined
}
