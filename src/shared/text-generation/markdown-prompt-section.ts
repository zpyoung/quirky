type PromptSection = 'instructions' | 'context' | 'user_guidance' | 'failure_output' | 'dictation'

/** Keep Markdown literal, even when the supplied text already contains XML or a CDATA terminator. */
export function markdownPromptSection(section: PromptSection, markdown: string): string {
  return `<${section}>\n<![CDATA[\n${markdown.replaceAll(']]>', ']]]]><![CDATA[>')}\n]]>\n</${section}>`
}
