import { execFile, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
/** Never waits for a password: without access it is better to say so. */
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
const git = async (dir, ...args) => (await run('git', ['-C', dir, ...args], { env, maxBuffer: 1 << 29 })).stdout

const LIMIT = 'GitHub allows no more requests for now.'
const problem = (status, repo, login) => {
  if (status === 422 || status === 404) return `There is no repository ${repo}, or you have no access to it`
  if (status === 401) return 'GitHub did not accept the token'
  if (status === 403 || status === 429) return `${LIMIT} ${login ? 'Try again in a minute.' : 'Log in with "gh auth login", or set GITHUB_TOKEN.'}`
  return `GitHub answered ${status}`
}

/** With the GitHub CLI there is no token to set up. Without it, a public repository can be read as a guest. */
async function search(repo, query, page) {
  const q = `repo:${repo} is:pr ${query}`
  const path = `search/issues?q=${encodeURIComponent(q)}&sort=created&order=desc&per_page=100&page=${page}`
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  const cli = spawnSync('gh', ['--version'], { stdio: 'ignore' }).status === 0
  if (cli) {
    try {
      return JSON.parse((await run('gh', ['api', path], { maxBuffer: 1 << 28 })).stdout)
    } catch (e) {
      const status = Number(/HTTP (\d{3})/.exec(e.stderr ?? '')?.[1])
      if (status && status !== 401) throw new Error(problem(status, repo, true))
      // Installed, but nobody is logged in: go on without it.
    }
  }
  const r = await fetch(`https://api.github.com/${path}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'twinpr', ...(token && { authorization: `Bearer ${token}` }) } }).catch((e) => {
    throw new Error(`GitHub can not be reached (${e.cause?.code ?? e.message})`)
  })
  if (!r.ok) throw new Error(problem(r.status, repo, token))
  return r.json()
}

/** The open pull requests of a repository, newest first. */
export async function openPulls(repo, { limit = 300, query = 'is:open' } = {}) {
  const out = []
  for (let page = 1; out.length < limit && page <= 10; page++) {
    const { items } = await search(repo, query, page)
    out.push(...items.map((i) => ({ number: i.number, title: i.title, body: i.body ?? '', author: i.user?.login ?? 'ghost', created: i.created_at, draft: i.draft, url: i.html_url })))
    if (items.length < 100) break
  }
  return out.slice(0, limit)
}

const cache = () => join(process.env.TWINPR_CACHE ?? process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'twinpr')

/** Gets the commits of the pull requests with git, which has no request limit. Files are fetched only when they are compared. */
export async function fetchPulls(repo, numbers, { url = `https://github.com/${repo}.git`, onProgress } = {}) {
  const dir = join(cache(), repo.replace('/', '+'))
  if (!existsSync(join(dir, 'HEAD'))) {
    mkdirSync(dir, { recursive: true })
    await git(dir, 'init', '-q', '--bare')
    await git(dir, 'config', 'remote.origin.url', url)
    await git(dir, 'config', 'remote.origin.promisor', 'true')
    await git(dir, 'config', 'remote.origin.partialclonefilter', 'blob:none')
  }
  const get = (...refs) => git(dir, 'fetch', '-q', '--no-tags', '--force', '--filter=blob:none', 'origin', ...refs)
  await get('+HEAD:refs/base').catch((e) => {
    throw new Error(`git can not read ${url}: ${(e.stderr ?? e.message).trim().split('\n').at(-1)}`)
  })
  const here = []
  for (let i = 0; i < numbers.length; i += 100) {
    const some = numbers.slice(i, i + 100)
    const refs = (list) => list.map((n) => `+refs/pull/${n}/head:refs/pull/${n}`)
    try {
      await get(...refs(some))
      here.push(...some)
    } catch {
      // One that is gone makes the whole fetch fail, so they are asked for one by one.
      for (const n of some) await get(...refs([n])).then(() => here.push(n), () => {})
    }
    onProgress?.(Math.min(i + 100, numbers.length), numbers.length)
  }
  return { dir, numbers: here }
}

/** Where a pull request left the main branch, its commits, and the names of the files it changes. */
export async function outline(dir, ref, base = 'refs/base') {
  const from = (await git(dir, 'merge-base', base, ref).catch(() => '')).trim()
  if (!from) return
  const [commits, names] = await Promise.all([git(dir, 'rev-list', '--no-merges', '--max-count=300', `${from}..${ref}`), git(dir, '-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', from, ref)])
  return { from, commits: commits.split('\n').filter(Boolean), paths: names.split('\n').filter(Boolean) }
}
export const diff = (dir, from, ref, paths) => git(dir, '-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-renames', '--no-ext-diff', '--no-color', from, ref, '--', ...paths.map((p) => `:(literal,top)${p}`))
