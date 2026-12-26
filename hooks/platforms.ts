// Asks the platforms what they are running. Kaggle and RunPod are found by themselves, any other platform is a command that prints its runs as JSON.

import type { EngineInterface } from 'claude-code'

import type { Offer, Run } from '../types'
import { type Row, clean, parse, timeOf } from './runs'

export const BUILT_IN = ['kaggle', 'runpod']

const RECENT = 3 * 86_400_000

export async function run($: EngineInterface, argv: readonly string[], cwd?: string, env: Record<string, string> = {}): Promise<string> {
  const { exitCode, stdout, stderr } = await $.process.run(argv, { cwd, env: { PYTHONUTF8: '1', ...env }, timeoutMs: 60_000 }).catch((error: unknown) => {
    throw /ENOENT|not found/i.test(String(error)) ? new Error(`"${argv[0]}" is not installed, or can't be found`) : error
  })
  if (exitCode !== 0) throw new Error(clean((stderr.trim() || stdout.trim()).split('\n').at(-1) ?? '', 200) || `It stopped with exit code ${exitCode}`)
  return stdout
}

let kaggleCommand: string[] | undefined // undefined: not found yet

async function findKaggle($: EngineInterface): Promise<string[] | null> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  if (home === undefined || !((await $.fs.exists(`${home}/.kaggle`)) || (await $.fs.exists(`${home}/.config/kaggle`)))) return null
  for (const command of [['kaggle'], ['uvx', 'kaggle']]) {
    if (await run($, [...command, '--version']).then(() => true, () => false)) return command
  }
  throw new Error("Kaggle's command-line tool can't be found. Install it with: pip install kaggle")
}

/** Notebooks and submissions, or null if Kaggle isn't set up here. */
// shortcut: of a notebook with several versions running only the newest is seen, Kaggle's list doesn't have the others
export async function kaggle($: EngineInterface, known: readonly Run[], now: number, isWhole: boolean): Promise<string | null> {
  const command = kaggleCommand ?? (await findKaggle($))
  if (command === null) return null
  kaggleCommand = command
  const list = async (...args: string[]) => {
    const text = await run($, [...command, ...args, '--format', 'json'])
    return /[[{]/.test(text) ? (parse(text) as Row[]) : [] // "No submissions found"
  }
  const open = known.filter(one => one.kind === 'open')
  const rows: Row[] = []

  // The list of notebooks has no state in it, so each one takes a call of its own: in between only those that were open.
  const latest = (await list('kernels', 'list', '--mine', '--sort-by', 'dateRun', '--page-size', '5')).map(one => ({ ref: String(one.ref), name: one.title, ran: one.lastRunTime }))
  const older = open.filter(one => one.url.includes('/code/') && !latest.some(other => other.ref === one.id)).map(one => ({ ref: one.id, name: one.name, ran: one.startedAt }))
  for (const { ref, name, ran } of [...latest, ...older]) {
    if (!isWhole && !open.some(one => one.id === ref)) continue
    const text = await run($, [...command, 'kernels', 'status', ref])
    const status = /status "([^"]+)"/.exec(text)?.[1]
    if (status === undefined) throw new Error(clean(text, 200))
    // While a notebook is queued, Kaggle still gives the time of the run before.
    rows.push({ id: ref, name, status, started: /QUEUED|NEW/.test(status) ? null : ran, url: `https://www.kaggle.com/code/${ref}` })
  }

  // Submissions: all competitions that are still going once in a while, in between only those with an open submission.
  const page = (slug: string) => `https://www.kaggle.com/competitions/${slug}/submissions`
  const isBusy = (slug: string) => open.some(one => one.url === page(slug))
  const entered = isWhole ? (await list('competitions', 'list', '--group', 'entered')).filter(one => (timeOf(one.deadline) ?? 0) > now) : []
  const busy = open.filter(one => one.url.endsWith('/submissions')).map(one => one.url)
  for (const slug of new Set([...entered.map(one => String(one.ref)), ...busy.map(url => url.replace('/submissions', ''))].map(url => url.split('/').at(-1) ?? ''))) {
    const all = await list('competitions', 'submissions', slug).catch((error: unknown): Row[] => {
      if (isBusy(slug)) throw error
      return [] // some competitions refuse the question
    })
    for (const { ref, description, fileName, status, date, publicScore } of all) {
      if ((timeOf(date) ?? 0) > now - RECENT || known.some(one => one.id === String(ref))) rows.push({ id: ref, name: description || fileName, status, date, publicScore, url: page(slug) })
    }
  }
  return JSON.stringify(rows)
}

/** Pods, through RunPod's own MCP server, so that no key is needed here. Null if this session doesn't have it. */
export async function runpod($: EngineInterface): Promise<string | null> {
  const tool = (await $.tool.list()).map(one => one.name).find(name => /^mcp__.*runpod.*__list-pods$/i.test(name))
  if (tool === undefined) return null
  const { content, isError } = await $.mcp.call(tool.slice('mcp__'.length, -'__list-pods'.length), 'list-pods', {})
  const text = content.map(block => ('text' in block ? String(block.text) : '')).join('')
  if (isError) throw new Error(text)
  return text
}

/** What could be added with a button: projects in this folder, or in one right below it, whose platform prints its runs. */
export async function lookAround($: EngineInterface, root: string): Promise<Offer[]> {
  const inside = await $.fs.list(root).catch(() => [])
  const folders = [root, ...inside.filter(one => one.kind === 'dir' && !/^\.|^node_modules$/.test(one.name)).slice(0, 40).map(one => `${root}/${one.name}`)]
  const offers: Offer[] = []
  for (const cwd of folders) {
    const folder = cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? 'this folder'
    const offer = (name: unknown, what: string, kind: string, command: string[]) => {
      const short = clean(name || folder, 24)
      offers.push({ platform: `${short} ${kind}`.toLowerCase(), label: `${what} of ${short}`, command, cwd })
    }
    const inFile = async (file: string) => (parse(await $.fs.read(`${cwd}/${file}`).catch(() => '{}')) ?? {}) as Row
    if (await $.fs.exists(`${cwd}/eas.json`)) {
      const app = (await inFile('app.json').catch(() => ({}))) as { expo?: { name?: unknown } }
      offer(app.expo?.name, 'Expo builds', 'builds', ['eas', 'build:list', '--json', '--non-interactive', '--limit', '20'])
    }
    if (await $.fs.exists(`${cwd}/.vercel/project.json`)) {
      const project = (await inFile('.vercel/project.json').catch(() => ({}))) as { projectName?: unknown }
      offer(project.projectName, 'Vercel deployments', 'deployments', ['vercel', 'ls', '--json', '--limit', '20'])
    }
    if (await $.fs.exists(`${cwd}/.github/workflows`)) {
      offer('', 'GitHub Actions', 'actions', ['gh', 'run', 'list', '--limit', '20', '--json', 'databaseId,displayTitle,workflowName,status,conclusion,url,startedAt,updatedAt'])
    }
  }
  return offers
}

/** The command as somebody would type it, to show it and to check it against the permission rules. */
export const typed = (command: readonly string[]) => command.map(one => (/^[\w@%+=:,./\\-]+$/.test(one) ? one : `'${one.replace(/'/g, `'\\''`)}'`)).join(' ')

/** The platform's own program, such as gh. One that is used for everything says nothing about the platform. */
export function program(command: readonly string[]): string {
  const name = (command[0] ?? '').split(/[\\/]/).at(-1)?.replace(/\.\w+$/, '') ?? ''
  return /^(curl|python[\d.]*|py|node|bash|sh|pwsh|powershell|cmd|npx|uvx?|ssh|docker|wsl)$/i.test(name) ? '' : name
}

/** Whether a command or a tool call may have started or stopped something on the platform. */
export function touches(text: string, names: readonly string[]): boolean {
  const low = text.toLowerCase()
  return names.filter(Boolean).some(name => {
    const at = low.indexOf(name.toLowerCase())
    return at >= 0 && /(^|[^a-z])(push|submit|create|run|start|trigger|launch|deploy|resume|restart|stop|cancel|terminate|delete)([^a-z]|$)/.test(low.slice(at + name.length).split(/[|;&\n]/)[0] ?? '')
  })
}
