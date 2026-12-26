import { expect, mock, test } from 'claude-code/testing'

const NOON = Date.UTC(2026, 11, 25, 12)
const MINUTE = 60_000
const START = { cwd: '/work', surface: 'terminal', isInteractive: true } as any
const WATCH = 'mcp__still-running__watch'
const RUNS = 'mcp__still-running__runs'

type World = {
  kaggle?: (args: string) => string // what the kaggle command prints
  pods?: () => unknown // what RunPod's MCP server answers
  other?: (argv: string[]) => string // any other command
  store?: Record<string, unknown>
  channel?: string // the terminal's own way to notify
  rule?: 'allow' | 'ask' | 'deny' // the person's permission rule for a new command
  answer?: string // what the person answers when asked, nothing if nobody is there
  session?: string
  system?: string
  login?: string // where Kaggle keeps the login
  draft?: string // what is in the prompt box
  files?: Record<string, string> // the project the session is in
}

function world(on: any, now: World) {
  const clock = mock.clock(on, { now: NOON })
  mock.store(on, now.store ?? {})
  mock.env(on, { USERPROFILE: '/home/me' })
  const saw = { calls: [] as string[], toasts: [] as string[], popups: [] as any[], asked: [] as string[], turns: [] as string[], other: [] as string[] }
  const files = Object.entries(now.files ?? {})
  const plain = (path: string) => path.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/')
  on('fs.exists', (_: unknown, e: any) => ({ value: /kaggle$/.test(e.path) ? now.kaggle !== undefined && plain(e.path) === (now.login ?? '/home/me/.kaggle') : files.some(([path]) => `${path}/`.startsWith(`${plain(e.path)}/`)) }))
  on('fs.read', (_: unknown, e: any) => ({ value: now.files?.[plain(e.path)] ?? '' }))
  on('fs.list', (_: unknown, e: any) => {
    const names = files.filter(([path]) => path.startsWith(`${plain(e.path)}/`)).map(([path]) => path.slice(plain(e.path).length + 1).split('/'))
    return { value: [...new Map(names.map(([name, ...rest]) => [name, { name, kind: rest.length > 0 ? 'dir' : 'file', size: 1, mtimeMs: 1, isLink: false }])).values()] }
  })
  on('ui.close', () => { saw.other.push('closed'); return { value: undefined } })
  on('prompt.read', () => ({ value: { text: now.draft ?? '', cursor: 0 } }))
  on('prompt.fill', (_: unknown, e: any) => { saw.other.push(`${e.mode}: ${e.text}`); return { isFilled: true, text: e.text, cursor: 0 } })
  on('process.run', (_: unknown, e: any) => {
    const line = e.argv.join(' ')
    let [exitCode, stdout, stderr] = [0, '', '']
    if (e.argv[0] === 'powershell.exe') saw.popups.push(e.init?.env ?? e.env)
    else {
      saw.calls.push(line)
      if (e.init?.cwd ?? e.cwd) saw.other.push(plain(e.init?.cwd ?? e.cwd))
      try { stdout = line.startsWith('kaggle ') ? now.kaggle!(line.slice(7)) : now.other!(e.argv) } catch (error) { [exitCode, stderr] = [1, (error as Error).message] }
    }
    return { value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.list', () => ({ value: now.pods === undefined ? [] : [{ name: 'mcp__runpod__list-pods' }] }))
  on('mcp.call', (_: unknown, e: any) => { saw.calls.push(`${e.server} ${e.tool}`); return { value: { content: [{ type: 'text', text: JSON.stringify(now.pods!()) }], isError: false } } })
  on('tool.check', (_: unknown, e: any) => ({ decision: e.tool === 'Bash' ? now.rule ?? 'ask' : 'allow' }))
  on('ui.toast', (_: unknown, e: any) => { saw.toasts.push(e.text); return { value: undefined } })
  on('ui.notify', () => ({ value: now.channel === undefined ? { isSent: false, reason: 'no-channel' } : { isSent: true, channel: now.channel } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.machine', () => ({ value: { sysname: now.system ?? 'Windows_NT', release: '10', machine: 'x86_64', packageManagers: [], runtimes: [] } }))
  on('session.cwd', () => ({ value: '/work' }))
  on('session.id', () => ({ value: now.session ?? 'me' }))
  on('prompt.submit', (_: unknown, e: any) => { saw.turns.push(e.text); return { text: e.text } })
  on('command.register', () => ({ value: { command: 'runs' } }))
  on('tool.register', (_: unknown, e: any) => ({ value: { tool: `mcp__still-running__${e.name}` } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('tool.call', (_: unknown, e: any) => {
    if (e.tool !== 'AskUserQuestion') return { result: { stdout: '', stderr: '' } }
    const { question } = e.questions[0] // this is how a mod's question to the person arrives
    saw.asked.push(question)
    return now.answer === undefined ? { deny: 'no one to ask' } : { result: { questions: e.questions, answers: { [question]: now.answer } } }
  })
  return { clock, saw }
}

/** A Kaggle account with one notebook and one submission. */
const kaggle = (state: { notebook: string; submission: string; score?: string; isDown?: boolean; ran?: string }) => (args: string) => {
  if (state.isDown) throw new Error('Connection refused')
  if (args.startsWith('--version')) return 'Kaggle CLI 2.2.6'
  if (args.startsWith('kernels list')) return JSON.stringify([{ ref: 'me/train', title: 'Train it', author: 'me', lastRunTime: state.ran ?? '2026-12-25T11:00:00.123456', totalVotes: 0 }])
  if (args.startsWith('kernels status')) return `me/train has status "KernelWorkerStatus.${state.notebook}"`
  if (args.startsWith('competitions list')) return JSON.stringify([
    { ref: 'https://www.kaggle.com/competitions/live', deadline: '2027-01-14T23:59:00' }, { ref: 'https://www.kaggle.com/competitions/over', deadline: '2024-01-14T23:59:00' },
    { ref: 'https://www.kaggle.com/competitions/hackathon', deadline: '2027-01-14T23:59:00' },
  ])
  if (args.startsWith('competitions submissions live')) return JSON.stringify([
    { ref: 77, fileName: 'submission.csv', date: '2026-12-25T11:30:00', description: 'blend 7', status: `SubmissionStatus.${state.submission}`, publicScore: state.score ?? '', privateScore: '' },
    { ref: 5, fileName: 'old.csv', date: '2026-12-01T11:30:00', description: 'old', status: 'SubmissionStatus.COMPLETE', publicScore: '0.5', privateScore: '' },
  ])
  return 'No submissions found'
}

const BAND = { plugin: 'still-running', component: 'AbovePrompt', surface: 'terminal', requestId: 'band', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 9 }, view: {} } } as any
const PANE = { plugin: 'still-running', component: 'Pane', surface: 'terminal', requestId: 'runs', props: { title: 'Runs', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} } } as any
const drawn = async ($: any, site: any) => {
  const ui = await $.ui.mount(site)
  const all = (await ui.findAll({ type: 'Text' })).map((one: any) => one.text)
  await ui.unmount()
  return all.join('\n')
}

test('Kaggle: it shows what runs, tells the end once with the score, and keeps the time', async ($, on) => {
  const state = { notebook: 'RUNNING', submission: 'PENDING', score: '' }
  const { clock, saw } = world(on, { kaggle: kaggle(state) })
  await $.session.start(START)
  await clock.settle()
  expect(await drawn($, BAND)).toContain('Runs: blend 7 pending 30 min · Train it running 1 h')
  expect(saw.calls.filter(line => line.includes('submissions over'))).toEqual([]) // that competition has ended
  expect(saw.toasts).toEqual([])

  // In between it only asks about what is open.
  saw.calls.length = 0
  await clock.advance(2 * MINUTE)
  expect(saw.calls.map(line => line.replace('kaggle ', '').split(' --')[0])).toEqual(['kernels list', 'kernels status me/train', 'competitions submissions live'])

  Object.assign(state, { notebook: 'COMPLETE', submission: 'COMPLETE', score: '0.715' })
  await clock.advance(2 * MINUTE)
  expect(saw.toasts.length).toBe(1)
  expect(saw.toasts[0]).toContain('2 runs have ended')
  expect(saw.popups).toEqual([expect.objectContaining({ TOAST_TITLE: '2 runs have ended', TOAST_TEXT: 'Train it: complete, took 1 h 4 min\nblend 7: complete, score 0.715, took 34 min' })])

  await clock.advance(60 * MINUTE)
  expect(saw.toasts.length).toBe(1)
  // It stays on screen until somebody has seen it.
  const ui = await $.ui.mount(BAND)
  expect((await ui.findAll({ type: 'Text' })).map((one: any) => one.text).join()).toContain('blend 7: complete, score 0.715')
  await ui.press({ key: 'ok' })
  await ui.unmount()
  expect(await drawn($, BAND)).not.toContain('blend 7')
  expect(await drawn($, PANE)).toMatch(/Kaggle, complete, score 0.715, took 34 min, ended \d\d:\d\d/)
})

test('Kaggle: a queued notebook does not get the time of its last run, and it is told once when it has run', async ($, on) => {
  const state = { notebook: 'QUEUED', submission: 'COMPLETE', ran: '2026-12-24T11:00:00' }
  const { clock, saw } = world(on, { kaggle: kaggle(state) })
  await $.session.start(START)
  await clock.settle()
  await clock.advance(4 * MINUTE)
  expect(await drawn($, BAND)).toContain('Train it queued for at least 4 min')
  Object.assign(state, { notebook: 'RUNNING', ran: '2026-12-25T12:05:00' })
  await clock.advance(6 * MINUTE)
  expect(await drawn($, BAND)).toContain('Train it running 5 min')
  expect(saw.toasts).toEqual([])
  state.notebook = 'ERROR'
  await clock.advance(2 * MINUTE)
  expect(saw.toasts).toEqual([expect.stringContaining('Train it: error, took 7 min')])
})

test('on a Mac and on Linux the system shows the notification, and a failure there does no harm', async ($, on) => {
  const now: World = { pods: () => ({ pods }), system: 'Darwin', other: () => { throw new Error('not allowed') } }
  let pods: unknown[] = [{ id: 'p1', name: 'trainer "x"; rm -rf', desiredStatus: 'RUNNING' }]
  const { clock, saw } = world(on, now)
  await $.session.start(START)
  await clock.settle()
  pods = []
  await clock.advance(2 * MINUTE)
  expect(saw.calls.at(-1)).toMatch(/^osascript .* RunPod: a run has ended trainer "x"; rm -rf: no longer listed$/) // as an argument of its own, never as code
  now.system = 'Linux'
  pods = [{ id: 'p2', name: 'other', desiredStatus: 'RUNNING' }]
  await clock.advance(15 * MINUTE)
  pods = []
  await clock.advance(2 * MINUTE)
  expect(saw.calls.at(-1)).toBe('notify-send RunPod: a run has ended other: no longer listed')
  expect(saw.toasts.length).toBe(2)
  expect(await drawn($, BAND)).toContain('other: no longer listed') // at once, not a minute later
})

test('RunPod: a pod shows its price, and a pod that is gone is not called finished', async ($, on) => {
  let pods: unknown[] = [{ id: 'p1', name: 'trainer', desiredStatus: 'RUNNING', costPerHr: 0.6, lastStartedAt: '2026-12-25T10:00:00Z' }]
  const { clock, saw } = world(on, { pods: () => ({ pods }) })
  await $.session.start(START)
  await clock.settle()
  expect(await drawn($, BAND)).toContain('trainer running 2 h, $1.20 so far')
  pods = []
  await clock.advance(2 * MINUTE)
  expect(saw.toasts[0]).toContain('trainer: no longer listed')
})

test('the line and the panel can be drawn everywhere, with every kind of run', async ($, on) => {
  const run = (kind: string, more = {}) => ({ id: kind, name: `run ${kind}`, word: kind, kind, score: '', perHour: 0, url: 'https://example.com/x', startedAt: NOON, endedAt: null, platform: 'p', foundAt: NOON, openAt: NOON, closedAt: kind === 'open' ? null : NOON, isNews: kind !== 'open', ...more })
  const runs = [run('open'), run('ok'), run('failed', { url: '' }), run('gone'), run('ok', { id: 'x', name: 'run more' })]
  const { clock } = world(on, { store: { 'board-1': { runs, checks: { p: { at: NOON, okAt: NOON, wholeAt: NOON, error: '' }, q: { at: NOON, okAt: null, wholeAt: 0, error: 'offline' } } } } })
  await $.session.start(START)
  await clock.settle()
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile']) {
    expect(await drawn($, { ...BAND, surface })).toContain('and 1 more')
    const pane = await drawn($, { ...PANE, surface })
    for (const text of ['run open', 'run failed', 'run gone', 'offline']) expect(pane).toContain(text)
  }
})

test('a platform that does not answer is shown as old, and nothing is called finished', async ($, on) => {
  const state = { notebook: 'RUNNING', submission: 'PENDING', isDown: false }
  const { clock, saw } = world(on, { kaggle: kaggle(state) })
  await $.session.start(START)
  await clock.settle()
  state.isDown = true
  await clock.advance(20 * MINUTE)
  expect(await drawn($, BAND)).toMatch(/Train it running .*\(Kaggle last answered \d\d:\d\d\)/)
  expect(await drawn($, PANE)).toContain('Connection refused')
  expect(saw.toasts).toEqual([])
})

test('nothing is drawn while nothing runs, and nobody is asked in a run without a person', async ($, on) => {
  const { clock, saw } = world(on, { kaggle: kaggle({ notebook: 'COMPLETE', submission: 'COMPLETE' }), store: { welcomed: true } })
  on('ui.render', ($: any, e: any) => { const { Text } = $.ui.resolve(e); return <Text>engine</Text> })
  await $.session.start({ ...START, isInteractive: false, surface: null })
  await clock.advance(5 * MINUTE)
  expect(saw.calls).toEqual([])
  await $.session.start(START)
  await clock.settle()
  expect(await drawn($, BAND)).toBe('engine')
})

test('another session that is asking right now is not doubled', async ($, on) => {
  const { clock, saw } = world(on, { kaggle: kaggle({ notebook: 'RUNNING', submission: 'PENDING' }), store: { claim: NOON + 5 * MINUTE } })
  await $.session.start(START)
  await clock.advance(4 * MINUTE)
  expect(saw.calls).toEqual([])
  await clock.advance(3 * MINUTE) // that session was closed in the middle, its claim runs out
  expect(saw.calls.length).toBeGreaterThan(0)
})

test('a command that starts something makes it look right away', async ($, on) => {
  const state = { notebook: 'COMPLETE', submission: 'COMPLETE' }
  const { clock, saw } = world(on, { kaggle: kaggle(state) })
  await $.session.start(START)
  await clock.settle()
  saw.calls.length = 0
  await $.tool.call({ tool: 'Bash', command: 'kaggle kernels status me/train' } as any)
  await clock.advance(10_000)
  expect(saw.calls).toEqual([])
  await $.tool.call({ tool: 'Bash', command: 'kaggle competitions submit live -f a.csv' } as any)
  await clock.advance(10_000)
  expect(saw.calls.some(line => line.includes('competitions submissions live'))).toBe(true)
})

const airflow = { platform: 'airflow', command: ['python', 'runs of airflow.py'] }
const dags = (state: string) => JSON.stringify({ dag_runs: [{ dag_run_id: 'r1', dag_id: 'sales', state, start_date: '2026-12-25T11:50:00Z', end_date: state === 'running' ? null : '2026-12-25T12:01:30Z' }] })

test('any platform: it is added after a yes to the exact command, and then followed like the others', async ($, on) => {
  let state = 'running'
  const { clock, saw } = world(on, { other: () => dags(state), answer: 'Yes', channel: 'kitty' })
  await $.session.start(START)
  await clock.settle()
  const added: any = await $.tool.call({ tool: WATCH, ...airflow } as any)
  expect(saw.asked[0]).toContain("python 'runs of airflow.py'")
  expect(added.result).toContain('sales: running 10 min (counted as still running)')
  expect(added.result).toContain('call the runs tool with follow now')
  state = 'failed'
  await clock.advance(2 * MINUTE)
  expect(saw.toasts[0]).toContain('sales: failed, took 12 min')
  expect(saw.popups).toEqual([]) // this terminal shows notifications itself
  const listed: any = await $.tool.call({ tool: RUNS } as any)
  expect(JSON.stringify(listed)).toContain('airflow: sales: failed')

  await $.tool.call({ tool: WATCH, platform: 'airflow', remove: true } as any)
  saw.calls.length = 0
  await clock.advance(30 * MINUTE)
  expect(saw.calls).toEqual([])
})

test('Claude can follow a run: its own session goes on when the run ends, once', async ($, on) => {
  const state = { notebook: 'RUNNING', submission: 'PENDING' }
  const { clock, saw } = world(on, { kaggle: kaggle(state), store: { follows: [{ session: 'other', platform: 'kaggle', id: '77', foundAt: NOON, then: 'not mine' }] } })
  await $.session.start(START)
  await clock.settle()
  const ask = async (follow: string, then?: string) => JSON.stringify(await $.tool.call({ tool: RUNS, follow, then } as any))
  expect(await ask('nothing like it')).toContain('no open run has')
  expect(await ask('')).not.toContain('Nothing is followed') // it only wanted the list
  expect(await ask('e')).toContain('2 open runs have')
  expect(await ask('train', 'download the results\nand compare them')).toContain('You will get a message here when')
  await clock.advance(4 * MINUTE)
  expect(saw.turns).toEqual([])
  Object.assign(state, { notebook: 'ERROR', submission: 'COMPLETE' })
  await clock.advance(30 * MINUTE)
  expect(saw.turns).toEqual(['The run that you followed on kaggle has ended: failed. The runs tool has the details. You wanted to do this then: download the results and compare them'])
})

const byPerson = { kind: 'composer' }

test('after installing it says once that it is on, and what it watches', async ($, on) => {
  const { clock } = world(on, { kaggle: kaggle({ notebook: 'COMPLETE', submission: 'COMPLETE' }) })
  await $.session.start(START)
  await clock.settle()
  expect(await drawn($, BAND)).toContain('still-running is on and watches Kaggle.')
  await $.prompt.submit({ text: 'hi', origin: byPerson } as any) // too early, it may not have been seen
  await clock.settle()
  expect(await drawn($, BAND)).toContain('still-running is on')
  await clock.advance(2 * MINUTE)
  await $.prompt.submit({ text: 'hi', origin: byPerson } as any)
  await clock.settle()
  expect(await drawn($, BAND)).not.toContain('still-running is on')
})

test('after installing it is never silent, not while it looks and not if there is nothing', async ($, on) => {
  const { clock } = world(on, {})
  await $.session.start(START)
  expect(await drawn($, BAND)).toContain('still-running is on and looks for what you use')
  await clock.advance(MINUTE)
  expect(await drawn($, BAND)).toContain('still-running is on, but has nothing to watch yet.')
})

test('what has ended goes away with the next message of the person, not with one of a machine', async ($, on) => {
  const state = { notebook: 'RUNNING', submission: 'COMPLETE' }
  const { clock } = world(on, { kaggle: kaggle(state), store: { welcomed: true } })
  await $.session.start(START)
  await clock.settle()
  state.notebook = 'COMPLETE'
  await clock.advance(4 * MINUTE)
  await $.prompt.submit({ text: 'x', origin: { kind: 'task-notification' } } as any)
  await clock.settle()
  expect(await drawn($, BAND)).toContain('Train it: complete')
  await $.prompt.submit({ text: 'x', origin: byPerson } as any)
  await clock.settle()
  expect(await drawn($, BAND)).not.toContain('Train it')
})

const SHOP = {
  '/work/readme.md': '', '/work/app/eas.json': '{}', '/work/app/app.json': '{ "expo": { "name": "Shop" } }', '/work/app/.github/workflows/test.yml': '',
  '/work/site/.vercel/project.json': '{ "projectName": "shop-site" }', '/work/node_modules/eas.json': '{}',
}
const builds = (status: string) => JSON.stringify([{ id: 'b1', status, gitCommitMessage: 'Light mode', createdAt: '2026-12-25T11:58:00Z', completedAt: null }])

test('projects in the folder can be added and stopped with a button', async ($, on) => {
  const now: World = { files: SHOP, other: argv => { if (argv[0] === 'eas') return builds('IN_PROGRESS'); throw new Error('Please log in with vercel login') } }
  const { clock, saw } = world(on, now)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ command: 'runs', args: '' } as any)
  const ui = await $.ui.mount(PANE)
  const text = async () => (await ui.findAll({ type: 'Text' })).map((one: any) => one.text).join('\n')
  expect(await text()).toMatch(/Expo builds of Shop[^]*GitHub Actions of app[^]*Vercel deployments of shop-site/)
  expect(await text()).toContain('runs: eas build:list --json --non-interactive --limit 20') // what the button does is no secret
  expect(saw.calls).toEqual([]) // looking around starts nothing

  await ui.press({ key: 'add shop builds' })
  expect(await text()).toContain('Added Expo builds of Shop: 1 found, 1 running now.')
  expect(saw.other).toContain('/work/app') // it ran in the folder of the project
  expect(saw.asked).toEqual([]) // the button was the yes
  expect(await text()).not.toContain('runs: eas build:list')
  await ui.press({ key: 'add shop-site deployments' })
  expect(await text()).toContain('Could not add Vercel deployments of shop-site: Please log in with vercel login')
  expect(await drawn($, BAND)).toContain('Runs: shop builds: Light mode in progress 2 min')

  await ui.press({ key: 'stop shop builds' })
  expect(await text()).toContain('shop builds is no longer watched.')
  await ui.unmount()
  saw.calls.length = 0
  await clock.advance(30 * MINUTE)
  expect(saw.calls).toEqual([])
})

test('for everything else it hands the sentence to the person, or to Claude', async ($, on) => {
  const now: World = {}
  const { clock, saw } = world(on, now)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ command: 'runs', args: '' } as any)
  expect(await drawn($, PANE)).toContain('Kaggle: looking for it')
  await clock.advance(MINUTE)
  const ui = await $.ui.mount(PANE)
  expect((await ui.findAll({ type: 'Text' })).map((one: any) => one.text).join('\n')).toMatch(/Kaggle shows up by itself once[^]*RunPod shows up by itself once/)
  await ui.press({ key: 'ask' })
  now.draft = 'half a message'
  await ui.press({ key: 'ask' })
  await ui.unmount()
  expect(saw.other).toEqual(['closed', 'append: Also watch my ', 'closed', 'append: \nAlso watch my '])
  await $.command.run({ command: 'runs', args: 'my Airflow at http://localhost:8080' } as any)
  await clock.advance(1000)
  expect(saw.turns).toEqual(['Add this with the watch tool of still-running: my Airflow at http://localhost:8080'])
})

test('Kaggle is also found where newer versions keep the login on Linux', async ($, on) => {
  const { clock } = world(on, { kaggle: kaggle({ notebook: 'RUNNING', submission: 'COMPLETE' }), login: '/home/me/.config/kaggle' })
  await $.session.start(START)
  await clock.settle()
  expect(await drawn($, BAND)).toContain('Train it running 1 h')
})

test('a missing tool is said in plain words', async ($, on) => {
  const { clock } = world(on, { kaggle: () => { throw new Error('nope') }, other: () => { throw new Error('nope') } })
  await $.session.start(START)
  await clock.settle()
  expect(await drawn($, PANE)).toContain("Kaggle's command-line tool can't be found. Install it with: pip install kaggle")
})

test('a command can run in another folder, and the question says so', async ($, on) => {
  const { clock, saw } = world(on, { other: () => dags('running'), answer: 'Yes' })
  await $.session.start(START)
  await clock.settle()
  await $.tool.call({ tool: WATCH, ...airflow, folder: '/elsewhere/dags' } as any)
  expect(saw.asked[0]).toContain('(in /elsewhere/dags)')
  expect(saw.other).toEqual(['/elsewhere/dags'])
})

test('a command never runs without permission', async ($, on) => {
  const now: World = { other: () => dags('running'), answer: 'No' }
  const { clock, saw } = world(on, now)
  await $.session.start(START)
  await clock.settle()
  const refused = async () => ((await $.tool.call({ tool: WATCH, ...airflow } as any)) as any).deny
  expect(await refused()).toContain('did not agree: No')
  now.answer = undefined // the question was closed, or nobody is at the prompt
  expect(await refused()).toContain('did not agree: no answer')
  expect(saw.asked.length).toBe(2)
  now.rule = 'deny'
  expect(await refused()).toContain("don't allow")
  Object.assign(now, { rule: 'allow', answer: 'Yes' })
  const long: any = await $.tool.call({ tool: WATCH, platform: 'airflow', command: ['curl', 'x'.repeat(500)] } as any)
  expect(long.deny).toContain('too long to be checked at a glance')
  expect(saw.asked.length).toBe(2)
  await clock.advance(30 * MINUTE)
  expect(saw.calls).toEqual([])
})

test('a command that prints something else is not added', async ($, on) => {
  const { clock, saw } = world(on, { other: () => 'Error: not logged in', rule: 'allow' })
  await $.session.start(START)
  await clock.settle()
  const added: any = await $.tool.call({ tool: WATCH, ...airflow } as any)
  expect(added.deny).toContain('not logged in')
  expect(saw.asked).toEqual([]) // the person's own rules allow this command
  saw.calls.length = 0
  await clock.advance(30 * MINUTE)
  expect(saw.calls).toEqual([])
})
