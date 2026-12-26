import { expect, test } from 'claude-code/testing'

import { EMPTY, MINUTE, fit, howItEnded, isDue, kindOf, merge, miss, parse, read, status, when } from '../hooks/runs'
import { program, touches, typed } from '../hooks/platforms'

const NOON = Date.UTC(2026, 11, 25, 12)
const brief = (text: unknown) => read(JSON.stringify(text)).runs.map(run => [run.name, run.word, run.kind])

test('it knows the words that platforms use for a state', () => {
  const words = {
    open: 'RUNNING queued in_progress IN_QUEUE InProgress pending scheduled PENDING_CANCEL_REQ canceling completing not_started STARTED created paused on_hold active submitted up_for_retry deferred BUILDING initializing NEW restarting ephemeral',
    failed: 'ERROR failed failure FAILED TIMED_OUT TIMEOUT timedOut cancelled canceled CANCEL_ACKNOWLEDGED crashed killed upstream_failed startup_failure NODE_FAIL OUT_OF_MEMORY PREEMPTED expired dead ACTION_REQUIRED stale',
    ok: 'COMPLETE completed success SUCCEEDED finished done EXITED stopped terminated passed ready skipped ended inactive neutral',
  }
  for (const [kind, all] of Object.entries(words)) for (const word of all.split(' ')) expect(`${word} ${kindOf(word)}`).toBe(`${word} ${kind}`)
  for (const word of ['deployed', 'unknown', '']) expect(kindOf(word)).toBe(null)
})

test('one reader is enough for the lists of very different platforms', () => {
  // GitHub Actions, as printed by gh
  expect(brief([
    { conclusion: 'success', databaseId: 1, displayTitle: 'Triage', startedAt: '2026-12-25T15:14:32Z', status: 'completed', updatedAt: '2026-12-25T15:14:46Z', url: 'https://github.com/cli/cli/actions/runs/1', workflowName: 'W' },
    { conclusion: 'failure', databaseId: 2, displayTitle: 'Build', status: 'completed' },
    { conclusion: '', databaseId: 3, displayTitle: 'Deploy', status: 'in_progress' },
    { conclusion: 'action_required', databaseId: 4, displayTitle: 'From a fork', status: 'completed' }, // it never ran, somebody has to approve it
  ])).toEqual([['Triage', 'success', 'ok'], ['Build', 'failure', 'failed'], ['Deploy', 'in progress', 'open'], ['From a fork', 'action required', 'failed']])
  // Airflow 3, as answered by its API: the id of a run is only unique together with its DAG
  const airflow = read(JSON.stringify({ dag_runs: [
    { dag_run_id: 'scheduled__1', dag_id: 'sales', queued_at: '2026-12-25T11:59:00Z', start_date: null, end_date: null, state: 'queued', triggering_user_name: 'Anonymous', dag_versions: [{ id: 'x', dag_id: 'sales' }], dag_display_name: 'Nightly sales' },
    { dag_run_id: 'scheduled__1', dag_id: 'stock', start_date: '2026-12-25T11:00:00.5Z', end_date: '2026-12-25T11:10:00Z', state: 'success', dag_display_name: 'stock' },
  ], total_entries: 2 })).runs
  expect(airflow.map(run => [run.id, run.name, run.kind, run.startedAt, run.endedAt])).toEqual([
    ['scheduled__1/sales', 'Nightly sales', 'open', NOON - MINUTE, null],
    ['scheduled__1/stock', 'stock', 'ok', NOON - 60 * MINUTE, NOON - 50 * MINUTE],
  ])
  // RunPod, with an hourly price. The pod still costs money, although nothing runs in it any more.
  const [pod] = read(JSON.stringify({ pods: [{ id: 'abc', name: 'training', desiredStatus: 'RUNNING', runtimeStatus: 'exited', costPerHr: 0.69, createdAt: '2026-12-25T10:00:00Z' }], pagination: { returned: 1 } })).runs
  expect([pod?.kind, pod?.perHour]).toEqual(['open', 0.69])
  // Expo builds have no name, so the commit message says what they are
  const [build] = read(JSON.stringify([{ id: '7f3a9c1e-0b42', status: 'IN_PROGRESS', platform: 'ANDROID', app: { id: 'x', name: 'Shop' }, gitCommitMessage: "Merge branch 'feature/new-cart'\n\nCo-Authored-By: x", createdAt: '2026-12-25T11:50:00Z', completedAt: null }])).runs
  expect([build?.id, build?.name, build?.word, build?.startedAt]).toEqual(['7f3a9c1e-0b42', "Merge branch 'feature/new-cart'", 'in progress', NOON - 10 * MINUTE])
  // Vercel leaves out the https of an address, and calls the end of a deployment "ready"
  const [deployed] = read(JSON.stringify({ contextName: 'me', deployments: [{ id: 'd1', name: 'shop', state: 'ERROR', url: 'shop-abc.vercel.app', createdAt: NOON, buildingAt: NOON + 1000, ready: NOON + MINUTE, target: 'production' }], pagination: {} })).runs
  expect(deployed).toEqual(expect.objectContaining({ name: 'shop', kind: 'failed', url: 'https://shop-abc.vercel.app', startedAt: NOON, endedAt: NOON + MINUTE }))
  // SageMaker, Vertex AI, Databricks and Hugging Face, written from memory: not checked against a real answer yet
  expect(brief({ TrainingJobSummaries: [{ TrainingJobName: 'xgb-1', TrainingJobArn: 'arn:1', TrainingJobStatus: 'InProgress' }] })).toEqual([['xgb-1', 'inprogress', 'open']])
  expect(brief([{ displayName: 'tune', name: 'projects/1/customJobs/2', state: 'JOB_STATE_SUCCEEDED' }])).toEqual([['tune', 'succeeded', 'ok']])
  expect(brief({ runs: [{ job_id: 1, run_id: 7, creator_user_name: 'me', run_name: 'etl', state: { life_cycle_state: 'TERMINATED', result_state: 'FAILED', state_message: '' } }] })).toEqual([['etl', 'failed', 'failed']])
  expect(brief([{ id: '64f', docker_image: 'python', status: { stage: 'RUNNING', message: null } }])).toEqual([['64f', 'running', 'open']])
})

test('an answer that it cannot read is an error, and never an empty list', () => {
  expect(read('{"pods":[],"pagination":{"returned":0}}').runs).toEqual([])
  expect(() => read('Please log in first')).toThrow('Please log in first')
  expect(() => read('{"error":"unauthorized"}')).toThrow('no list of runs')
  expect(() => read('[{"id":1,"colour":"red"}]')).toThrow('The fields are: id, colour')
  expect(() => read('[{"id":1,"state":"deployed"}]')).toThrow("doesn't know these states: deployed")
  expect(read('[{"id":1,"state":"deployed"},{"id":2,"state":"running"}]').unknown).toEqual(['deployed'])
  expect(parse('Warning: old version\n[1]\nBye')).toEqual([1])
})

test('names from outside cannot send codes to the terminal, and only https links are kept', () => {
  const [run] = read(JSON.stringify([{ id: 1, name: 'evil\u001b]0;x\u0007\u202e name\nline', state: 'running', url: 'javascript:alert(1)' }])).runs
  expect(run?.name).toBe('evil ]0;x name')
  expect(run?.url).toBe('')
})

const seen = (state: string, more = {}) => read(JSON.stringify([{ id: 1, name: 'train', state, started_at: '2026-12-25T11:00:00Z', ...more }])).runs

test('the end is as exact as somebody was watching', () => {
  const first = merge(EMPTY, 'p', seen('running'), NOON, true)
  expect(first.news).toEqual([])
  const soon = merge(first.board, 'p', seen('done'), NOON + 2 * MINUTE, true)
  expect(soon.news.map(run => status(run, NOON))).toEqual(['done, took 1 h 2 min'])
  // nobody was watching for ten hours
  const [night] = merge(first.board, 'p', seen('done'), NOON + 600 * MINUTE, true).news
  expect(when(night!, NOON + 600 * MINUTE)).toMatch(/^ended between .* and /)
  expect(status(night!, NOON)).toBe('done')
  // the platform knows better
  const [exact] = merge(first.board, 'p', seen('done', { ended_at: '2026-12-25T14:30:00Z' }), NOON + 600 * MINUTE, true).news
  expect(status(exact!, NOON)).toBe('done, took 3 h 30 min')
})

test('only what ends from now on is news', () => {
  const old = merge(EMPTY, 'p', seen('done'), NOON, true)
  expect(old.news).toEqual([]) // it had ended before the first look, so all it can say is when it started
  expect(when(old.board.runs[0]!, NOON)).toMatch(/^started /)
  expect(merge(old.board, 'p', seen('done'), NOON + MINUTE, true).news).toEqual([]) // told once
  const quick = merge(old.board, 'p', [...seen('done'), ...seen('failed', { id: 2, started_at: '2026-12-25T12:01:00Z' })], NOON + 15 * MINUTE, true)
  expect(quick.news.map(run => run.id)).toEqual(['2']) // started and ended between two looks
})

test('a run that the platform drops is not called finished, and may come back', () => {
  const { board } = merge(EMPTY, 'p', seen('running'), NOON, true)
  const gone = merge(board, 'p', [], NOON + 2 * MINUTE, true)
  expect(gone.news.map(run => [run.kind, run.word])).toEqual([['gone', 'no longer listed']])
  expect(merge(gone.board, 'p', seen('running'), NOON + 4 * MINUTE, true).board.runs.map(run => run.kind)).toEqual(['open'])
  // an error is no answer at all, so nothing changes but the note
  const missed = miss(board, 'p', 'offline', NOON + 2 * MINUTE)
  expect([missed.runs, missed.checks.p?.okAt, missed.checks.p?.error]).toEqual([board.runs, NOON, 'offline'])
})

test('a notebook or pod that runs again is a new run, and the last one is kept', () => {
  const first = merge(EMPTY, 'p', seen('failed', { ended_at: '2026-12-25T11:08:00Z' }), NOON, true).board
  const queued = merge(first, 'p', seen('queued', { started_at: null }), NOON + 15 * MINUTE, true)
  expect(queued.board.runs.map(run => [run.kind, status(run, NOON + 20 * MINUTE)])).toEqual([['open', 'queued for at least 5 min'], ['failed', 'failed, took 8 min']])
  const running = merge(queued.board, 'p', seen('running', { started_at: '2026-12-25T12:30:00Z' }), NOON + 32 * MINUTE, true)
  expect([running.news.length, status(running.board.runs[0]!, NOON + 40 * MINUTE)]).toEqual([0, 'running 10 min'])
  // whoever followed the first run is told how that one ended, not that it runs again
  const followed = { session: 's', platform: 'p', id: '1', then: '' }
  expect(howItEnded(queued.board, { ...followed, foundAt: NOON })).toBe('failed')
  expect(howItEnded(queued.board, { ...followed, foundAt: NOON + 15 * MINUTE })).toBe(null)
  expect(howItEnded(EMPTY, { ...followed, foundAt: NOON })).toBe('no longer listed')
  // or it ran again from start to end between two looks
  const again = merge(first, 'p', seen('done', { started_at: '2026-12-25T12:01:00Z', ended_at: '2026-12-25T12:09:00Z' }), NOON + 15 * MINUTE, true)
  expect([again.news.map(run => status(run, NOON)), again.board.runs.length]).toEqual([['done, took 8 min'], 2])
})

test('the newest is on top, also among runs that had ended before the first look', () => {
  const at = (id: number, state: string, start: string, more = {}) => ({ id, name: `run ${id}`, state, started_at: `2026-12-25T${start}:00Z`, ...more })
  const one = merge(EMPTY, 'p', read(JSON.stringify([at(1, 'done', '09:00'), at(2, 'done', '11:00'), at(3, 'running', '08:00'), at(4, 'running', '11:30')])).runs, NOON, true).board
  const two = merge(one, 'q', read(JSON.stringify([at(5, 'failed', '10:00', { ended_at: '2026-12-25T10:00:07Z' })])).runs, NOON + MINUTE, true).board
  expect(two.runs.map(run => run.id)).toEqual(['4', '3', '2', '5', '1'])
  expect(status(two.runs[3]!, NOON)).toBe('failed, took 7 s')
})

test('it looks often only while something runs', () => {
  const busy = merge(EMPTY, 'p', seen('running'), NOON, true).board
  const idle = merge(EMPTY, 'p', seen('done'), NOON, true).board
  expect([1, 2, 14, 15].map(minutes => [isDue(busy, 'p', NOON + minutes * MINUTE), isDue(idle, 'p', NOON + minutes * MINUTE)])).toEqual([[false, false], [true, false], [true, false], [true, true]])
  expect(isDue(EMPTY, 'p', NOON)).toBe(true)
})

test('what does not fit into the line is counted', () => {
  expect(fit(['one running 1 h', 'two running 2 h', 'three queued'], 80)).toBe('one running 1 h · two running 2 h · three queued')
  expect(fit(['one running 1 h', 'two running 2 h', 'three queued'], 47)).toBe('one running 1 h · two running 2 h · +1 more')
  expect(fit(['one running 1 h', 'two running 2 h', 'three queued'], 10)).toBe('one running 1 h · +2 more')
})

test('a pod shows what it has cost so far', () => {
  const pod = seen('running', { costPerHr: 0.5 })
  const { board } = merge(EMPTY, 'runpod', pod, NOON, true)
  expect(status(board.runs[0]!, NOON)).toBe('running 1 h, $0.50 so far')
})

test('it notices commands that start something, and no others', () => {
  const names = ['kaggle']
  for (const text of ['.venv/Scripts/kaggle.exe kernels push -p build', 'cd x && uvx kaggle competitions submit name -f a.csv', 'mcp__kaggle__create-thing']) expect(touches(text, names)).toBe(true)
  for (const text of ['kaggle kernels status me/x', 'kaggle competitions submissions name', 'ls kaggle && git push', 'echo run']) expect(touches(text, names)).toBe(false)
})

test('a program that is used for everything does not stand for a platform', () => {
  expect(['gh', 'C:/bin/runpodctl.exe', 'curl', '/usr/bin/python3', '.venv/Scripts/python.exe', 'uvx'].map(one => program([one, 'x']))).toEqual(['gh', 'runpodctl', '', '', '', ''])
  expect(touches('python run_all.py', ['airflow', program(['python', 'runs.py'])])).toBe(false)
  expect(touches('gh workflow run deploy', ['github', program(['gh', 'run', 'list'])])).toBe(true)
})

test('a command is shown as it would be typed', () => {
  expect(typed(['bash', '-c', "rm -rf ~; echo 'x'"])).toBe(`bash -c 'rm -rf ~; echo '\\''x'\\'''`)
  expect(typed(['gh', 'run', 'list', '--json', 'a,b'])).toBe('gh run list --json a,b')
})
