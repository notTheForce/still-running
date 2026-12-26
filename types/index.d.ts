/** open: queued or running. gone: it was open, and the platform doesn't list it any more. */
export type Kind = 'open' | 'ok' | 'failed' | 'gone'

/** A run as a platform lists it. Times are in milliseconds, null if the platform doesn't say. */
export type Seen = {
  id: string
  name: string
  word: string // the platform's own word for its state
  kind: Kind
  score: string
  perHour: number // what it costs in dollars, 0 if the platform doesn't say
  url: string
  startedAt: number | null
  endedAt: number | null
}

export type Run = Seen & {
  platform: string
  foundAt: number // first seen
  openAt: number | null // last seen open
  closedAt: number | null // first seen ended, so it ended between these two
  isNews: boolean // it ended, and nobody has seen that yet
}

/** at: last tried. okAt: last time it worked. wholeAt: last time everything was looked up. */
export type Check = { at: number; okAt: number | null; wholeAt: number; error: string }
export type Board = { runs: Run[]; checks: Record<string, Check> }

/** A platform that was added: a command that prints its runs, and the folder it runs in. */
export type Source = { platform: string; command: string[]; cwd: string }
/** One that could be added with a button. */
export type Offer = Source & { label: string }

/** note: what the last button did. isNew: the welcome line has not been seen yet. */
export type View = { board: Board; now: number; sources: string[]; offers: Offer[]; note: string; isNew: boolean }

/** A session that wants to go on when a run ends. The run is known by its id and by when it was first seen. */
export type Follow = { session: string; platform: string; id: string; foundAt: number; then: string }

/** What Claude gives the tool, before anything in it has been checked. */
export type WatchInput = { platform?: unknown; command?: unknown; folder?: unknown; remove?: unknown }

declare module 'claude-code' {
  interface PluginState {
    'still-running': { view: Shaped<View> }
  }
  interface McpToolInputs {
    'mcp__still-running__runs': { follow?: unknown; then?: unknown }
    'mcp__still-running__watch': WatchInput
  }
}
