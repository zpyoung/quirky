import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import type { PluggableList } from 'unified'

export const commentMarkdownParsePlugins = [remarkGfm, remarkCjkFriendly] satisfies PluggableList
