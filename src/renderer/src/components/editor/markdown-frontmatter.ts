import type { Options as RemarkFrontMatterOptions } from 'remark-frontmatter'

// Parsers must accept the same --- (YAML) and +++ (TOML) blocks as FRONTMATTER_RE in src/shared/markdown-frontmatter.ts.
export const MARKDOWN_FRONT_MATTER_FORMATS: RemarkFrontMatterOptions = ['yaml', 'toml']
