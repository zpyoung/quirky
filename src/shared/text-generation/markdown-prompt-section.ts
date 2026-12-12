type PromptSection = 'instructions' | 'context' | 'user_guidance' | 'failure_output' | 'dictation'

/**
 * Keep Markdown literal, even when the supplied text already contains XML or a CDATA terminator.
 *
 * The blank lines matter to a Markdown viewer: a tag line alone ends its HTML block at the next blank
 * line, but a CDATA opener starts a block that runs through blank lines to the first `]]>`. Text that
 * itself holds `]]>` is split for XML and stays literal only up to that point.
 */
export function markdownPromptSection(section: PromptSection, markdown: string): string {
  return `<${section}>\n\n<![CDATA[\n${markdown.replaceAll(']]>', ']]]]><![CDATA[>')}\n]]>\n\n</${section}>`
}
