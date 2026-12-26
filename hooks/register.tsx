// still-running: shows what runs on other platforms above the prompt, says when it ends, and keeps the times.
// It checks by itself between turns, and all open sessions share one list, so only one of them asks the platforms.

import { atom, read as readState, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, Follow, Offer, Run, Seen, Source, View, WatchInput } from '../types'
import { BUILT_IN, kaggle, lookAround, program, run, runpod, touches, typed } from './platforms'
import { EMPTY, MINUTE, clean, clock, fit, howItEnded, isDue, isWholeDue, merge, miss, read, status, when } from './runs'

const PANE = 'runs'
const BOARD = 'board-1' // a new name when the fields change, so that no old list is read as a new one
const START: View = { board: EMPTY, now: 0, sources: [], offers: [], note: '', isNew: false }
const view = atom({ plugin: 'still-running', key: 'view' } as const, START, { shape: 'view-2' })
const LOOKED = 90_000 // by then every window has shown it for at least half a minute

// Both tools are in sight from the start: behind the search for tools a small model doesn't find them, and polls in a loop.
const LIST = {
  name: 'runs',
  title: 'Runs',
  description:
    "Lists the user's runs on Kaggle, RunPod and every platform added with the watch tool: state, start, end, score or cost. " +
    'It is kept up to date without you, and the user is told when a run ends, so never wait for one in a loop or a background task. ' +
    'The user is told, but you are not. If you should do or say something when a run ends, call this with follow: you get a message in this session then, and can end your turn.',
  isDeferred: false,
  inputSchema: {
    type: 'object',
    properties: {
      follow: { type: 'string', description: 'Part of the name of the open run to follow' },
      then: { type: 'string', description: 'What you will do when it has ended, in one sentence' },
    },
  },
}
const WATCH = {
  name: 'watch',
  title: 'Watch a platform',
  description:
    'Use this when the user wants to watch, follow or monitor runs, jobs or pipelines on a platform such as Airflow, GitHub Actions, Slurm or Modal, instead of checking them yourself. ' +
    'It goes on after this turn, shows them above the prompt in every session, and tells the user when one ends. Kaggle and RunPod are watched already. ' +
    "It takes a command that prints the platform's latest runs as JSON, newest first, with an id, a name, a state, and start and end times. " +
    'It finds the list in there by itself, whatever its fields are called, so the plain answer of an API will do: gh run list --json with those fields, or curl with the address of the dagRuns of Airflow. ' +
    'It runs every 2 to 15 minutes, without a shell. ' +
    'Never put a key, token or password into it: write a small script that reads it from the environment or a file. Then compare the runs in the answer with what the platform shows.',
  isDeferred: false,
  inputSchema: {
    type: 'object',
    required: ['platform'],
    properties: {
      platform: { type: 'string', description: 'A short name that the user will recognize, such as airflow or shop builds' },
      command: { type: 'array', items: { type: 'string' }, description: 'The program and its arguments, one by one' },
      folder: { type: 'string', description: 'The folder it has to run in, if that is not the one of this session' },
      remove: { type: 'boolean', description: 'true to stop watching this platform' },
    },
  },
}

let isBusy = false
let startedAt = 0 // when this window was opened
let sources: Source[] = [] // the platforms that were added, as of the last look
const forced = new Set<string>() // platforms on which something was just started

const load = async ($: EngineInterface) => ((await $.store.get(BOARD)) as Board | undefined) ?? EMPTY
const loadSources = async ($: EngineInterface) => (sources = ((await $.store.get('sources')) as Source[] | undefined) ?? [])

/** Several sessions write to the same list, so a change is made again if another one came first. */
async function change<T>($: EngineInterface, key: string, empty: T, make: (old: T) => T): Promise<void> {
  for (let tries = 0; tries < 10; tries++) {
    const { value, version } = await $.store.get(key, { isVersioned: true })
    if ((await $.store.set(key, make((value as T | undefined) ?? empty), { ifVersion: version })).isSet) return
  }
  throw new Error(`Could not save ${key}`)
}

async function show($: EngineInterface, more: Partial<View> = {}): Promise<void> {
  const next = { board: await load($), now: await $.clock.now(), sources: (await loadSources($)).map(one => one.platform), isNew: (await $.store.get('welcomed')) !== true, ...more }
  await update($, view, old => ({ ...old, ...next }))
}

/** The person has seen what ended, and the welcome. */
async function markSeen($: EngineInterface, before = Infinity): Promise<void> {
  const { board, isNew } = await readState($, view)
  const isOld = (one: Run) => one.isNews && (one.closedAt ?? 0) < before
  if (isNew && startedAt < before) await $.store.set('welcomed', true)
  if (board.runs.some(isOld)) await change($, BOARD, EMPTY, old => ({ ...old, runs: old.runs.map(one => (isOld(one) ? { ...one, isNews: false } : one)) }))
  await show($)
}

async function openPane($: EngineInterface): Promise<boolean> {
  const { isPlaced } = await $.ui.open({ id: PANE, title: 'Runs', focus: true, closeOnEscape: true })
  if (!isPlaced) return false
  await markSeen($)
  await show($, { note: '' })
  const offers = await lookAround($, await $.session.cwd())
  await update($, view, old => ({ ...old, offers }))
  return true
}

/** Runs the command once, and only adds the platform if its answer can be read. */
async function add($: EngineInterface, { platform, command, cwd }: Source): Promise<{ runs: Seen[]; unknown: string[] }> {
  const { runs, unknown } = read(await run($, command, cwd))
  await change($, 'sources', [] as Source[], old => [...old.filter(one => one.platform !== platform), { platform, command, cwd }])
  const now = await $.clock.now()
  await change($, BOARD, EMPTY, old => merge(old, platform, runs, now, true).board)
  await show($)
  return { runs, unknown }
}

async function remove($: EngineInterface, platform: string): Promise<void> {
  await change($, 'sources', [] as Source[], old => old.filter(one => one.platform !== platform))
  await change($, BOARD, EMPTY, ({ runs, checks: { [platform]: _, ...checks } }) => ({ runs: runs.filter(one => one.platform !== platform), checks }))
  await show($, { note: `${platform} is no longer watched.` })
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The Add button. Pressing it is the yes: the command is one of ours, it only lists, and it's shown next to the button. */
async function press($: EngineInterface, offer: Offer): Promise<void> {
  await update($, view, old => ({ ...old, note: `Adding ${offer.label}…` }))
  const note = await add($, offer).then(
    ({ runs }) => `Added ${offer.label}: ${runs.length} found, ${runs.filter(one => one.kind === 'open').length} running now.`,
    error => `Could not add ${offer.label}: ${reason(error)}`,
  )
  await update($, view, old => ({ ...old, note }))
}

/** For everything that has no button: the person only has to finish the sentence. */
async function askClaude($: EngineInterface): Promise<void> {
  await $.ui.close({ id: PANE })
  const { text: draft } = await $.prompt.read()
  await $.prompt.fill({ text: `${draft === '' ? '' : '\n'}Also watch my `, mode: 'append' }) // a message that was half written stays
  $.ui.toast('Finish the sentence, for example: Also watch my Airflow runs at http://localhost:8080', { timeoutMs: 20_000 })
}

const TOAST = `$x = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime]::new()
$safe = $env:TOAST_TITLE, $env:TOAST_TEXT | ForEach-Object { [Security.SecurityElement]::Escape($_) }
$x.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$($safe[0])</text><text>$($safe[1])</text></binding></visual></toast>")
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime]::new($x))`

async function tell($: EngineInterface, news: readonly Run[], now: number): Promise<void> {
  const title = news.length === 1 ? `${named(news[0]?.platform ?? '')}: a run has ended` : `${news.length} runs have ended`
  const text = news.slice(0, 4).map(one => `${news.length === 1 ? short(one.name, 60) : called(one, 60)}: ${status(one, now)}`).join('\n')
  $.ui.toast(`${title}. ${text}`, { timeoutMs: 15_000 })
  const sent = await $.ui.notify(text, { title })
  // Many terminals show no notifications of their own, at most a sound: the ones of Windows and VS Code, for example. Then the system does it.
  if (sent.isSent ? sent.channel !== 'terminal_bell' : sent.reason === 'disabled' || sent.reason === 'refused') return
  const { sysname } = await $.session.machine()
  if (sysname === 'Windows_NT') await run($, ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', TOAST], undefined, { TOAST_TITLE: title, TOAST_TEXT: text })
  else if (sysname === 'Darwin') await run($, ['osascript', '-e', 'on run a', '-e', 'display notification (item 2 of a) with title (item 1 of a)', '-e', 'end run', title, text])
  else await run($, ['notify-send', title, text])
}

async function ask($: EngineInterface, platform: string, known: readonly Run[], now: number, isWhole: boolean): Promise<string | null> {
  if (platform === 'kaggle') return kaggle($, known, now, isWhole)
  if (platform === 'runpod') return runpod($)
  const source = sources.find(one => one.platform === platform)
  return source === undefined ? null : run($, source.command, source.cwd)
}

async function check($: EngineInterface, platform: string): Promise<void> {
  const now = await $.clock.now()
  const board = await load($)
  const isWhole = forced.has(platform) || isWholeDue(board, platform, now)
  let seen: Seen[]
  try {
    const text = await ask($, platform, board.runs.filter(one => one.platform === platform), now, isWhole)
    if (text === null) return // not set up in this session
    seen = read(text).runs
  } catch (error) {
    await change($, BOARD, EMPTY, old => miss(old, platform, reason(error), now))
    return
  }
  let news: Run[] = []
  await change($, BOARD, EMPTY, old => {
    const merged = merge(old, platform, seen, now, isWhole)
    news = merged.news
    return merged.board
  })
  // A system that shows no notifications is no reason to stop here.
  if (news.length > 0) await tell($, news, now).catch(error => $.ui.log(String(error), { to: 'debug' }))
}

/** Remembers that this session wants to go on when a run ends. */
async function follow($: EngineInterface, part: string, then: string): Promise<string> {
  const open = openOnes(await load($))
  const found = open.filter(one => `${one.name} ${one.id}`.toLowerCase().includes(part.toLowerCase()))
  const [run] = found
  if (run === undefined || found.length > 1) {
    return `Nothing is followed: ${found.length === 0 ? 'no open run has' : `${found.length} open runs have`} "${part}" in the name. Open: ${open.map(one => one.name).join('; ') || 'nothing'}`
  }
  const mine: Follow = { session: await $.session.id(), platform: run.platform, id: run.id, foundAt: run.foundAt, then }
  await change($, 'follows', [] as Follow[], old => [...old.filter(one => one.session !== mine.session || one.id !== mine.id), mine].slice(-50))
  return `You will get a message here when "${run.name}" ends.`
}

/** Starts a turn in this session for each run that it followed and that has ended. */
async function goOn($: EngineInterface): Promise<void> {
  const all = ((await $.store.get('follows')) as Follow[] | undefined) ?? []
  if (all.length === 0) return
  const [session, board] = [await $.session.id(), await load($)]
  for (const one of all.filter(one => one.session === session)) {
    const how = howItEnded(board, one)
    if (how === null) continue
    await change($, 'follows', [] as Follow[], old => old.filter(other => other.session !== session || other.id !== one.id))
    // No name in here: it can be somebody else's text, such as the title of a pull request.
    const text = `The run that you followed on ${one.platform} has ended: ${how}. The runs tool has the details.${one.then === '' ? '' : ` You wanted to do this then: ${one.then}`}`
    void $.prompt.submit({ text }).catch(error => $.ui.log(String(error), { to: 'debug' })) // it waits until the session is idle
  }
}

async function tick($: EngineInterface): Promise<void> {
  if (isBusy) return
  isBusy = true
  try {
    const now = await $.clock.now()
    const board = await load($)
    await loadSources($)
    const due = [...BUILT_IN, ...sources.map(one => one.platform)].filter(name => forced.has(name) || isDue(board, name, now))
    const { value, version } = await $.store.get('claim', { isVersioned: true })
    const isFree = typeof value !== 'number' || value < now // another session may be asking right now
    if (due.length > 0 && isFree && (await $.store.set('claim', now + 5 * MINUTE, { ifVersion: version })).isSet) {
      try {
        for (const name of due) {
          await check($, name)
          forced.delete(name)
        }
      } finally {
        await $.store.delete('claim')
      }
    }
    await show($)
    await goOn($)
  } catch (error) {
    $.ui.log(String(error), { to: 'debug' }) // it runs in the background, and tries again in a minute
  } finally {
    isBusy = false
  }
}

const short = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text)
const NAMES: Record<string, string> = { kaggle: 'Kaggle', runpod: 'RunPod' }
const named = (platform: string) => NAMES[platform] ?? platform
const listed = (names: readonly string[]) => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

/** Kaggle's and RunPod's own names say enough. For the others the platform is what people think of. */
const called = (one: Run, length: number) => (BUILT_IN.includes(one.platform) ? short(one.name, length) : `${one.platform}: ${short(one.name, length)}`)
const openOnes = (board: Board) => board.runs.filter(one => one.kind === 'open')
const LOOK = { open: { mark: '•', color: 'text' }, ok: { mark: '✓', color: 'success' }, failed: { mark: '✗', color: 'error' }, gone: { mark: '?', color: 'warning' } } as const

/** The platforms whose answer is too old to trust, although something was running there. */
function late(board: Board, now: number): string {
  const names = [...new Set(openOnes(board).map(one => one.platform))]
  const old = names.filter(name => now - (board.checks[name]?.okAt ?? 0) > 10 * MINUTE)
  return old.map(name => ` (${named(name)} last answered ${clock(board.checks[name]?.okAt ?? now, now)})`).join('')
}

const checked = (board: Board, now: number) =>
  Object.entries(board.checks).map(([name, one]) => (one.error === '' ? `${name} ${clock(one.at, now)}` : `${name}: no answer at ${clock(one.at, now)}, ${one.error}`))

function report({ board, now }: View): string {
  const line = (one: Run) =>
    [`- ${one.platform}: ${one.name}: ${status(one, now)}`, one.startedAt !== null && `started ${clock(one.startedAt, now)}`, one.kind !== 'open' && !when(one, now).startsWith('started') && when(one, now), one.url].filter(Boolean).join(', ')
  const open = openOnes(board)
  const ended = board.runs.filter(one => one.kind !== 'open').slice(0, 20)
  return [
    `Open now: ${open.length === 0 ? 'nothing' : ''}`, ...open.map(line),
    `Ended, newest first: ${ended.length === 0 ? 'nothing yet' : ''}`, ...ended.map(line),
    `Last checked: ${checked(board, now).join(' · ') || 'not yet'}. All times are local.`,
  ].join('\n')
}

async function watch($: EngineInterface, input: WatchInput): Promise<string> {
  const platform = clean(input.platform ?? '', 30).toLowerCase()
  if (platform === '') throw new Error('It needs a name for the platform')
  if (BUILT_IN.includes(platform)) throw new Error(`${platform} is found by itself, there is nothing to add or remove`)
  if (input.remove === true) {
    await remove($, platform)
    return `${platform} is no longer watched.`
  }
  const command = input.command
  if (!Array.isArray(command) || command.length === 0 || !command.every((one): one is string => typeof one === 'string')) throw new Error('It needs the command as a list of texts')
  const here = await $.session.cwd()
  const cwd = typeof input.folder === 'string' && input.folder.trim() !== '' ? input.folder.trim() : here
  // It will run again and again with nobody looking, so it takes the person's own rule for this command, or their yes to exactly this text.
  const shown = typed(command)
  if (shown.length > 500) throw new Error('The command is too long to be checked at a glance. Put it into a small script') // in a small window its start would scroll out of sight
  const { decision, reason: why } = await $.tool.check({ tool: 'Bash', input: { command: shown } })
  if (decision === 'deny') throw new Error(`The permission rules don't allow this command${why === undefined ? '' : `: ${why}`}`)
  if (decision !== 'allow') {
    const question = `${shown}\n${cwd === here ? '' : `(in ${cwd})\n`}\nRun this every 2 to 15 minutes while Claude Code is open, to watch ${platform}?`
    const answer = await $.ui.ask(question, { options: ['Yes', 'No'], header: 'Watch' }).catch(() => 'no answer')
    if (answer !== 'Yes') throw new Error(`The user did not agree: ${answer}`)
  }
  const { runs, unknown } = await add($, { platform, command, cwd })
  const now = await $.clock.now()
  const mine = (await load($)).runs.filter(one => one.platform === platform)
  return [
    `Watching ${platform} from now on. It recognized ${runs.length} runs:`,
    ...mine.slice(0, 10).map(one => `- ${one.name}: ${status(one, now)} (counted as ${one.kind === 'open' ? 'still running' : one.kind})`),
    ...(unknown.length > 0 ? [`Left out, because it doesn't know these states: ${unknown.join(', ')}`] : []),
    ...(mine.some(one => one.kind === 'open') ? ['The user is told when one of them ends, but you are not. If you should do or say something then, call the runs tool with follow now.'] : []),
  ].join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    if (!e.isInteractive) return started
    startedAt = await $.clock.now()
    await $.command.register({ name: 'runs', description: 'What is running on other platforms, what has ended, and what else could be watched', argumentHint: '[something else to watch]', immediate: true })
    await $.tool.register(LIST)
    await $.tool.register(WATCH)
    $.clock.every(MINUTE, () => void tick($))
    await show($) // the first look can take half a minute, and whoever has just installed this waits for a sign of life
    void tick($)
    return started
  })

  on('command.run', { command: 'runs' }, async ($, e) => {
    const wish = clean(e.args, 500)
    if (wish !== '') {
      $.clock.after(100, () => void $.prompt.submit({ text: `Add this with the watch tool of still-running: ${wish}` })) // not possible while the command itself runs
      return { text: `Asking Claude to watch: ${wish}` }
    }
    await show($)
    return { text: (await openPane($)) ? 'Runs are shown beside the chat.' : report(await readState($, view)) }
  })

  // Whoever writes the next message has the line right above it, so nobody has to find the OK button.
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'composer') void markSeen($, (await $.clock.now()) - LOOKED)
    return next(e)
  })

  on('tool.run', { tool: 'mcp__still-running__runs' }, async ($, e) => {
    const { follow: part, then } = e
    await tick($)
    const followed = typeof part === 'string' && part.trim() !== '' ? `${await follow($, part.trim(), clean(then ?? '', 500))}\n\n` : ''
    return { result: followed + report(await readState($, view)) }
  })

  // Answered ahead of the permission check, because it asks the person itself, with the whole command in the question.
  on('tool.call', { tool: 'mcp__still-running__watch' }, async ($, e) => {
    try {
      return { result: await watch($, e) }
    } catch (error) {
      return { deny: `Not changed. ${reason(error)}` }
    }
  })

  // Something may have been started just now: look right away instead of in 15 minutes.
  on('tool.call', { tool: /^(Bash|PowerShell|mcp__.*)$/ }, async ($, e, next) => {
    const ran = await next(e)
    const text = e.tool.startsWith('mcp__') ? e.tool : String((e as { command?: unknown }).command ?? '')
    const all: Array<[string, string[]]> = [
      ...BUILT_IN.map((name): [string, string[]] => [name, [name]]),
      ...sources.map((one): [string, string[]] => [one.platform, [one.platform, program(one.command)]]),
    ]
    const names = all.filter(([, words]) => touches(text, words)).map(([name]) => name)
    if (names.length > 0) {
      names.forEach(name => forced.add(name))
      $.clock.after(5_000, () => void tick($))
    }
    return ran
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { board, now, isNew } = await readState($, view)
    const open = openOnes(board)
    const news = board.runs.filter(one => one.isNews)
    const isWelcome = isNew && now > 0
    if (e.props.hasSurvey || (open.length + news.length === 0 && !isWelcome)) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const old = late(board, now)
    const room = e.props.bodyColumns - 'Runs: '.length - old.length - ' [ All ]'.length
    const seen = listed(Object.keys(board.checks).map(named))
    return (
      <Box flexDirection="column">
        {isWelcome && (
          <Box gap={1}>
            <Text wrap="truncate-end">
              still-running is on{seen !== '' ? ` and watches ${seen}. What runs there shows up here.` : now - startedAt < MINUTE ? ' and looks for what you use…' : ', but has nothing to watch yet.'}
            </Text>
            <Box flexShrink={0} gap={1}>
              <Button key="more" label="Add more" variant="primary" onPress={async () => void (await openPane($))} />
              <Button key="fine" label="OK" onPress={() => markSeen($)} />
            </Box>
          </Box>
        )}
        {news.length > 0 && (
          <Box gap={1}>
            <Box flexDirection="column" flexShrink={1}>
              {news.slice(0, 3).map(one => (
                <Text color={LOOK[one.kind].color} wrap="truncate-end">
                  {LOOK[one.kind].mark} {called(one, 40)}: {status(one, now)}
                </Text>
              ))}
              {news.length > 3 && <Text dimColor>and {news.length - 3} more</Text>}
            </Box>
            <Box flexShrink={0}>
              <Button key="ok" label="OK" onPress={() => markSeen($)} />
            </Box>
          </Box>
        )}
        {open.length > 0 && (
          <Box gap={1}>
            <Text dimColor wrap="truncate-end">
              Runs: {fit(open.map(one => `${called(one, 24)} ${status(one, now)}`), room)}
              {old}
            </Text>
            <Box flexShrink={0}>
              <Button key="all" label="All" onPress={async () => void (await openPane($))} />
            </Box>
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Link, Text } = $.ui.resolve(e)
    const { board, now, sources: added, offers, note } = await readState($, view)
    // The link comes last: a terminal without links writes the whole address.
    const entry = (one: Run) => (
      <Box flexDirection="column">
        <Text wrap="truncate-end">
          <Text color={LOOK[one.kind].color}>{LOOK[one.kind].mark}</Text> {one.name}
        </Text>
        <Text dimColor wrap="truncate-end">
          {'  '}
          {[named(one.platform), status(one, now), when(one, now)].filter(Boolean).join(', ')} {one.url !== '' && <Link href={one.url} label="open" />}
        </Text>
      </Box>
    )
    const open = openOnes(board)
    const ended = board.runs.filter(one => one.kind !== 'open').slice(0, 5) // the buttons below have to stay in view
    const rest = offers.filter(one => !added.includes(one.platform))
    return (
      <Box flexDirection="column">
        <Text dimColor>Tab goes to the buttons, Enter presses one, Esc closes this.</Text>
        {note !== '' && <Text color="suggestion">{note}</Text>}
        <Text> </Text>
        <Text weight="bold">Running now</Text>
        {open.length === 0 ? <Text dimColor>Nothing</Text> : open.map(entry)}
        <Text> </Text>
        <Text weight="bold">Ended</Text>
        {ended.length === 0 ? <Text dimColor>Nothing yet</Text> : ended.map(entry)}
        <Text> </Text>
        <Text weight="bold">Watched</Text>
        {Object.entries(board.checks).map(([name, one]) => (
          <Box gap={1}>
            <Text wrap="truncate-end" color={one.error === '' ? undefined : 'warning'}>
              {named(name)}: {one.error === '' ? `checked ${clock(one.at, now)}` : `no answer at ${clock(one.at, now)}. ${one.error}`}
            </Text>
            {added.includes(name) && (
              <Box flexShrink={0}>
                <Button key={`stop ${name}`} label="Stop" onPress={() => remove($, name)} />
              </Box>
            )}
          </Box>
        ))}
        {board.checks.kaggle === undefined && <Text dimColor>{now - startedAt < MINUTE ? 'Kaggle: looking for it…' : "Kaggle shows up by itself once you're logged in with its own command-line tool."}</Text>}
        {board.checks.runpod === undefined && now - startedAt >= MINUTE && <Text dimColor>RunPod shows up by itself once its MCP server is connected in Claude Code.</Text>}
        <Text> </Text>
        <Text weight="bold">Add</Text>
        {rest.slice(0, 6).map(one => (
          <Box flexDirection="column">
            <Box gap={1}>
              <Text wrap="truncate-end">{one.label}</Text>
              <Box flexShrink={0}>
                <Button key={`add ${one.platform}`} label="Add" onPress={() => press($, one)} />
              </Box>
            </Box>
            <Text dimColor wrap="truncate-end">
              {'  '}runs: {typed(one.command)}
            </Text>
          </Box>
        ))}
        <Box gap={1}>
          <Text wrap="truncate-end">Airflow, Slurm, your own script or anything else</Text>
          <Box flexShrink={0}>
            <Button key="ask" label="Ask Claude" onPress={() => askClaude($)} />
          </Box>
        </Box>
      </Box>
    )
  })
}
