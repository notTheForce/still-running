// Reads the runs in what a platform prints, keeps track of them, and puts them into words. Nothing in here talks to a platform.

import type { Board, Check, Follow, Kind, Run, Seen } from '../types'

export const MINUTE = 60_000
export const EMPTY: Board = { runs: [], checks: {} }
export type Row = Record<string, unknown>

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const plain = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, '')
/** Names come from outside, so nothing in them may reach the terminal as a control code. */
export const clean = (value: unknown, length = 120) => String(value).replace(/[\s\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, length)

/** What a platform's word for a state means, or null for a word it doesn't know. */
export function kindOf(word: string): Kind | null {
  const w = word.toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, '')
  if (/ing$|cancel_?req/.test(w)) return 'open' // running, pending, canceling
  if (/fail|error|crash|cancel|abort|kill|time_?d?_?out|expire|memory|preempt|reject|denied|dead|incomplete|unsucc|action_?req|stale/.test(w)) return 'failed'
  if (/progress|queue|pend|schedul|wait|creat|start|submit|new|hold|manual|pause|suspend|defer|block|retry|(?<!in)active|ephemeral|initial/.test(w)) return 'open'
  if (/succ|complete|done|finish|ended|exit|stop|terminat|pass|ready|skip|inactive|neutral/.test(w)) return 'ok'
  return null
}

function words(row: Row): string[] {
  return Object.entries(row).flatMap(([key, value]) => {
    if (!/(state|status|conclusion|result|phase|stage)$/.test(plain(key)) || /^(last|prev)/.test(plain(key))) return []
    if (isRow(value)) return words(value)
    if (typeof value !== 'string' || value === '' || value.length > 40) return []
    return [clean(value).replace(/^.*(status|state)[._]/i, '').replace(/_/g, ' ').toLowerCase()] // JOB_STATE_RUNNING: running
  })
}

/** Some platforms split the state in two, such as "completed" and "failure". The worse one counts. */
function stateOf(row: Row): { word: string; kind: Kind | null } | null {
  const all = words(row).map(word => ({ word, kind: kindOf(word) }))
  for (const kind of ['failed', 'open', 'ok']) {
    const found = all.find(one => one.kind === kind)
    if (found !== undefined) return found
  }
  return all[0] ?? null
}

function idOf(row: Row): string {
  const keys = Object.keys(row).filter(key => ['string', 'number'].includes(typeof row[key]) && row[key] !== '')
  const exact = keys.filter(key => plain(key) === 'id')
  const ids = exact.length > 0 ? exact : keys.filter(key => /id$/.test(plain(key)))
  const use = ids.length > 0 ? ids : keys.filter(key => /(^ref|arn|name)$/.test(plain(key)))
  return use.map(key => row[key]).join('/')
}

function nameOf(row: Row): string {
  const keys = Object.keys(row).filter(key => typeof row[key] === 'string' && row[key] !== '')
  const named = ['displaytitle', 'displayname', 'title', 'name', 'runname', 'jobname', 'description'].map(name => keys.find(key => plain(key) === name))
  const said = keys.find(one => /message$/.test(plain(one)) && !/error|fail|state|status/.test(plain(one))) // a commit message
  const key = named.find(one => one !== undefined)
    ?? keys.find(one => /name$/.test(plain(one)) && !/user|owner|author|image|branch|host|file/.test(plain(one)))
    ?? said
    ?? keys.find(one => /id$/.test(plain(one)) && !/run/.test(plain(one))) // the pipeline says more than the number of its run
    ?? keys.find(one => /id$/.test(plain(one)))
  return clean(key === undefined ? idOf(row) : String(row[key]).trim().split('\n')[0])
}

/** A time without a zone counts as UTC. */
export function timeOf(value: unknown): number | null {
  if (typeof value === 'number') return value > 1e12 ? value : value > 1e9 ? value * 1000 : null
  const found = typeof value === 'string' ? /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d)(:\d\d)?(?:\.\d+)?\s*(Z|[+-]\d\d:?\d\d)?/.exec(value) : null
  if (found === null) return null
  const [, day, minute, second = ':00', zone = 'Z'] = found
  const at = Date.parse(`${day}T${minute}${second}${zone.replace(/(\d\d)(\d\d)$/, '$1:$2')}`)
  return at > Date.UTC(2000, 0) ? at : null // some print the year 1 for "not yet"
}

function firstTime(row: Row, ...patterns: RegExp[]): number | null {
  for (const pattern of patterns) {
    for (const [key, value] of Object.entries(row)) {
      const at = pattern.test(plain(key)) ? timeOf(value) : null
      if (at !== null) return at
    }
  }
  return null
}

const isRun = (row: Row) => stateOf(row) !== null && idOf(row) !== ''

/** The list of runs, wherever it is in there. */
function listIn(data: unknown, depth = 0): Row[] | null {
  if (Array.isArray(data)) return data.every(isRow) ? data : null
  if (!isRow(data) || depth > 3) return null
  const values = Object.values(data)
  const lists = values.filter(Array.isArray).flatMap(value => { const list = listIn(value); return list === null ? [] : [list] })
  const found = lists.find(list => list.some(isRun))
  if (found !== undefined) return found
  if (isRun(data)) return [data]
  for (const value of values) {
    const inside = isRow(value) ? listIn(value, depth + 1) : null
    if (inside !== null) return inside
  }
  return lists[0] ?? null
}

/** The JSON in what a command printed, which may have a warning around it. */
export function parse(text: string): unknown {
  try {
    return JSON.parse(text.slice(text.search(/[[{]/), Math.max(text.lastIndexOf(']'), text.lastIndexOf('}')) + 1))
  } catch {
    throw new Error(`It didn't print JSON, but: ${clean(text, 200) || 'nothing'}`)
  }
}

/** The runs in what a platform printed, and the words for a state that it doesn't know. */
export function read(text: string): { runs: Seen[]; unknown: string[] } {
  const rows = listIn(parse(text))
  if (rows === null) throw new Error("There is no list of runs in what it printed")
  const runs: Seen[] = []
  const unknown = new Set<string>()
  for (const row of rows) {
    const state = stateOf(row)
    const id = clean(idOf(row), 300)
    if (state === null || id === '' || runs.some(run => run.id === id)) continue
    if (state.kind === null) { unknown.add(state.word); continue }
    const field = (pattern: RegExp) => Object.entries(row).find(([key, value]) => pattern.test(plain(key)) && value !== null && value !== '')?.[1]
    const url = String(field(/^(html|web|run|runpage|page|app|dashboard|console)?(url|link)$/) ?? '')
    runs.push({
      id, name: nameOf(row), word: state.word, kind: state.kind,
      score: clean(field(/score$/) ?? '', 20), perHour: Number(field(/^cost.*h(ou)?r$/) ?? 0) || 0,
      url: /^https:\/\/\S+$/.test(url) ? url : /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(url) ? `https://${url}` : '', // Vercel leaves out the https
      startedAt: firstTime(row, /^(last)?start|starttime$/, /^(creat|submit|queue|date$)|creationtime$/),
      endedAt: state.kind === 'open' ? null : firstTime(row, /^(end|finish|complet|stop|terminat|closed|ready$)|endtime$/, /^updated/),
    })
  }
  if (rows.length > 0 && runs.length === 0) {
    throw new Error(unknown.size > 0 ? `It doesn't know these states: ${[...unknown].join(', ')}` : `Nothing in the list has a state. The fields are: ${clean(Object.keys(rows[0] ?? {}).join(', '), 200)}`)
  }
  return { runs, unknown: [...unknown] }
}

const startOf = (run: Run) => run.startedAt ?? run.foundAt
/** As well as anybody knows. Of a run that was never seen open only the start is certain. */
const endOf = (run: Run) => run.endedAt ?? (run.openAt === null ? run.startedAt : null) ?? run.closedAt ?? 0

/** Takes in what a platform lists now. `news` are the runs that ended since the last time. */
export function merge(board: Board, platform: string, seen: readonly Seen[], now: number, isWhole: boolean): { board: Board; news: Run[] } {
  const check = board.checks[platform]
  const before = new Map(board.runs.filter(run => run.platform === platform).map(run => [run.id, run]))
  const history: Run[] = []
  const mine = seen.map((one): Run => {
    let old = before.get(one.id)
    before.delete(one.id)
    // The same notebook or pod runs again under its old id. What is known of the last time is kept.
    if (old !== undefined && (old.kind === 'ok' || old.kind === 'failed') && (one.kind === 'open' || (one.startedAt ?? 0) > endOf(old))) {
      history.push({ ...old, id: formerId(old) })
      old = undefined
    }
    const run: Run = { ...one, platform, foundAt: old?.foundAt ?? now, openAt: old?.openAt ?? null, closedAt: null, isNews: false }
    if (one.kind === 'open') return { ...run, openAt: now }
    if (old !== undefined && old.kind !== 'open') return { ...run, closedAt: old.closedAt, isNews: old.isNews }
    // A run that started and ended between two checks is news. One that had ended before the first check isn't.
    return { ...run, closedAt: now, isNews: old !== undefined || (one.startedAt ?? 0) > (check?.okAt ?? Infinity) }
  })
  const rest = [...before.values()].map((old): Run => (old.kind === 'open' ? { ...old, kind: 'gone', word: 'no longer listed', closedAt: now, isNews: true } : old))
  const all = [...board.runs.filter(run => run.platform !== platform), ...mine, ...rest, ...history]
  const ended = all.filter(run => run.kind !== 'open').sort((a, b) => endOf(b) - endOf(a))
  const checked: Check = { at: now, okAt: now, wholeAt: isWhole ? now : check?.wholeAt ?? now, error: '' }
  return {
    board: { runs: [...all.filter(run => run.kind === 'open').sort((a, b) => startOf(b) - startOf(a)), ...ended.slice(0, 100)], checks: { ...board.checks, [platform]: checked } },
    news: [...mine, ...rest].filter(run => run.isNews && run.closedAt === now),
  }
}

/** The id under which a run is kept once the same notebook or pod runs again. */
const formerId = (run: { id: string; foundAt: number }) => `${run.id} ${run.foundAt}`

/** How a followed run ended, or null while it's open. A run that has left the list long ago counts as ended. */
export function howItEnded(board: Board, one: Follow): string | null {
  const run = board.runs.find(run => run.platform === one.platform && run.foundAt === one.foundAt && (run.id === one.id || run.id === formerId(one)))
  if (run?.kind === 'open') return null
  return run?.kind === 'ok' ? 'finished' : run?.kind === 'failed' ? 'failed' : 'no longer listed'
}

/** The platform didn't answer. What was known stays, and is shown as old. */
export function miss(board: Board, platform: string, error: string, now: number): Board {
  const old = board.checks[platform]
  return { ...board, checks: { ...board.checks, [platform]: { at: now, okAt: old?.okAt ?? null, wholeAt: old?.wholeAt ?? 0, error: clean(error, 200) } } }
}

/** Every 2 minutes while something runs, otherwise every 15. A few seconds early is fine, or a whole minute would be lost. */
export function isDue(board: Board, platform: string, now: number): boolean {
  const isOpen = board.runs.some(run => run.platform === platform && run.kind === 'open')
  return now - (board.checks[platform]?.at ?? 0) >= (isOpen ? 2 : 15) * MINUTE - 5_000
}

export const isWholeDue = (board: Board, platform: string, now: number) => now - (board.checks[platform]?.wholeAt ?? 0) >= 15 * MINUTE - 5_000

/** As many as fit into one line, and how many are left out. */
export function fit(parts: readonly string[], room: number): string {
  const first = (count: number) => parts.slice(0, count).join(' · ')
  if (parts.length < 2 || first(parts.length).length <= room) return first(parts.length)
  let count = parts.length - 1
  while (count > 1 && first(count).length + ' · +9 more'.length > room) count--
  return `${first(count)} · +${parts.length - count} more`
}

export function span(ms: number): string {
  if (ms < MINUTE) return `${Math.max(0, Math.round(ms / 1000))} s`
  const minutes = Math.round(ms / MINUTE)
  if (minutes < 60) return `${minutes} min`
  if (minutes >= 48 * 60) return `${Math.round(minutes / 1440)} days`
  return minutes % 60 === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/** The time of day, with the date if it isn't today. */
export function clock(at: number, now: number): string {
  const day = new Date(at)
  const time = `${String(day.getHours()).padStart(2, '0')}:${String(day.getMinutes()).padStart(2, '0')}`
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][day.getMonth()]
  return day.toDateString() === new Date(now).toDateString() ? time : `${day.getDate()} ${month} ${time}`
}

/** When it ended, to the minute only if somebody was watching. For a run that had ended before the first look, when it started. */
export function when(run: Run, now: number): string {
  if (run.endedAt !== null) return `ended ${clock(run.endedAt, now)}`
  if (run.closedAt === null) return ''
  if (run.openAt === null) return run.startedAt === null ? `ended before ${clock(run.closedAt, now)}` : `started ${clock(run.startedAt, now)}`
  return isWatched(run) ? `ended ${clock(run.closedAt, now)}` : `ended between ${clock(run.openAt, now)} and ${clock(run.closedAt, now)}`
}

const isWatched = (run: Run) => run.openAt !== null && run.closedAt !== null && run.closedAt - run.openAt <= 5 * MINUTE

/** Its state in a few words: "running 12 min, $0.14 so far" or "complete, score 0.715, took 9 h 2 min". */
export function status(run: Run, now: number): string {
  if (run.kind === 'open') {
    const age = now - startOf(run)
    return `${run.word} ${run.startedAt === null ? 'for at least ' : ''}${span(age)}${run.perHour > 0 ? `, $${((run.perHour * age) / 3_600_000).toFixed(2)} so far` : ''}`
  }
  const end = run.endedAt ?? (isWatched(run) ? run.closedAt : null)
  return [run.word, run.score && `score ${run.score}`, end !== null && run.startedAt !== null && `took ${span(end - run.startedAt)}`].filter(Boolean).join(', ')
}
