type ListedRun = { runId: string; updatedAt: string }
type ListPage<Run> = { runs: readonly Run[]; cursor?: string | null }

/**
 * Pages a list that the provider sorts by last change. A position names a run, so a run that
 * changes between two pages moves above both, or takes the position back to the top with it.
 */
export class RunList<Run extends ListedRun, Page extends ListPage<Run>> {
  private readonly read: (cursor?: string) => Promise<Page>
  private readonly shown = new Map<string, Run>()
  /** When each run had last changed as the list gave it. The panel updates the rows themselves. */
  private readonly listed = new Map<string, string>()
  private position: string | null = null

  constructor(read: (cursor?: string) => Promise<Page>) {
    this.read = read
  }

  get hasOlder(): boolean {
    return this.position !== null
  }

  runs(): Run[] {
    return [...this.shown.values()].sort((left, right) =>
      left.updatedAt === right.updatedAt
        ? Number(left.runId < right.runId) - Number(left.runId > right.runId)
        : Number(left.updatedAt < right.updatedAt) - Number(left.updatedAt > right.updatedAt)
    )
  }

  async readFirst(): Promise<Page> {
    return this.readAfter(null)
  }

  /** Reads on until a page has something new, because a position that moved up repeats pages. */
  async readOlder(): Promise<Page> {
    let page: Page
    let loaded: number
    do {
      loaded = this.shown.size
      page = await this.readAfter(this.position)
    } while (this.position !== null && this.shown.size === loaded)
    return page
  }

  /** Adds the runs that changed since their page was read, which are at the top of the list now. */
  async catchUp(): Promise<void> {
    let pages: number
    do {
      const known = new Map(this.listed)
      const isUnchanged = (run: Run) => known.get(run.runId) === run.updatedAt
      let page: Page | null = null
      pages = 0
      do {
        page = await this.read(page?.cursor ?? undefined)
        this.keep(page.runs)
        pages += 1
      } while (page.cursor && !page.runs.some(isUnchanged))
      // More can change while several pages are read. One page is a single moment.
    } while (pages > 1)
  }

  private async readAfter(position: string | null): Promise<Page> {
    const page = await this.read(position ?? undefined)
    this.keep(page.runs)
    this.position = page.cursor ?? null
    return page
  }

  private keep(runs: readonly Run[]): void {
    for (const run of runs) {
      this.shown.set(run.runId, run)
      this.listed.set(run.runId, run.updatedAt)
    }
  }
}
