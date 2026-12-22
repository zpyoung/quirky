/** What the panel shell hands each page. */
export type PanelContext = {
  // oxlint-disable-next-line typescript/no-explicit-any -- worker replies are typed by the reading view
  call: (name: string, input?: Record<string, unknown>) => Promise<any>
  go: (page: string, id?: string) => unknown
  render: (page: string, id?: string) => Promise<void>
  perform: (work: () => Promise<void>) => unknown
  save: (name: string, input: Record<string, unknown>, page?: string, id?: string) => unknown
  open: (issueId: string) => unknown
  clear: () => void
  message: (text: string, failed?: boolean) => void
  id: string
  owner: boolean
  reviewer: boolean
  project?: { key?: string }
  onShown?: () => unknown
}
