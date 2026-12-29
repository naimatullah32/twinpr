#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { parseArgs, styleText } from 'node:util'
import { findTwins, openPulls } from './index.js'
import { diff, outline } from './github.js'
import { issuesOf, readDiff } from './compare.js'

const HELP = `twinpr finds open pull requests that do the same work

  twinpr owner/repo              every group of twins in the project
  twinpr owner/repo 123          the twins of one pull request
  twinpr owner/repo --issue 45   who is already working on an issue
  twinpr                         in your clone: is somebody already doing what your branch does?

  --closes 45    the issue that your branch closes
  --limit 300    how many of the newest open pull requests to look at, up to 1000
  --json         print the result as JSON

It only reads. It writes no comments and closes nothing.
Exit code 1 means that twins were found.`

const fail = (message) => {
  console.error(message)
  process.exit(2)
}
let args
try {
  args = parseArgs({ allowPositionals: true, options: { issue: { type: 'string' }, closes: { type: 'string' }, limit: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } })
} catch (e) {
  fail(e.message)
}
const { values, positionals } = args
if (values.help) {
  console.log(HELP)
  process.exit(0)
}
const number = (text, what) => (/^#?\d+$/.test(text) ? Number(text.replace('#', '')) : fail(`${what} must be a number`))
const limit = values.limit ? Math.min(1000, number(values.limit, '--limit')) : 300
const local = (...a) => {
  try {
    return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}
let repo = /^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(positionals[0] ?? '')?.[1]
if (positionals[0] && !repo) fail(`${positionals[0]} is not a repository. Write it as owner/repo.`)
const one = positionals[1] && number(positionals[1], 'The pull request')
const issue = values.issue && number(values.issue, '--issue')

/** What the branch you are on changes. */
async function branch() {
  const remote = ['upstream', 'origin'].find((r) => local('remote', 'get-url', r))
  if (!remote) fail('This is not a clone of a GitHub repository. Use twinpr owner/repo.')
  repo = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(local('remote', 'get-url', remote))?.[1] ?? fail(`${remote} is not on GitHub`)
  const base = [`${remote}/HEAD`, `${remote}/main`, `${remote}/master`].find((b) => local('rev-parse', '--verify', '-q', b)) ?? fail(`Run git fetch ${remote} first`)
  const root = local('rev-parse', '--show-toplevel')
  const p = { number: 0, title: local('log', '-1', '--format=%s'), body: local('log', '--format=%B', `${base}..HEAD`), ...(await outline(root, 'HEAD', base)) }
  if (!p.paths?.length) fail('Your branch changes nothing yet. Commit your work first, or use --issue.')
  if (values.closes) p.body += `\nCloses #${number(values.closes, '--closes')}`
  return { ...p, issues: issuesOf(p, repo), files: readDiff(await diff(root, p.from, 'HEAD', p.paths)) }
}

const tty = process.stderr.isTTY
const paint = (style, s) => (process.stdout.isTTY || process.env.FORCE_COLOR ? styleText(style, s) : s)
const count = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`
try {
  const mine = repo ? undefined : await branch()
  const pulls = await openPulls(repo, { limit })
  const by = new Map(pulls.map((p) => [p.number, p]))
  const row = (n) => {
    const p = by.get(n)
    return `  ${paint('bold', `#${n}`.padEnd(7))} ${p.created.slice(0, 10)}  ${`${p.author}${p.draft ? ' (draft)' : ''}`.padEnd(20)}  ${p.title.length > 68 ? `${p.title.slice(0, 65)}...` : p.title}`
  }
  if (issue) {
    const on = pulls.filter((p) => issuesOf(p, repo).has(`${repo.toLowerCase()}#${issue}`))
    if (values.json) console.log(JSON.stringify(on.map(({ body, ...p }) => p), null, 2))
    else console.log(on.length ? `${count(on.length, 'open pull request')} for issue #${issue}\n\n${on.map((p) => row(p.number)).join('\n')}` : `No open pull request says that it closes #${issue}.`)
    process.exit(on.length ? 1 : 0)
  }
  if (one && !by.has(one)) fail(`#${one} is not among the ${count(pulls.length, 'newest open pull request')}.${pulls.length >= limit ? ' Try a higher --limit.' : ''}`)
  const r = await findTwins(repo, pulls, { mine, onProgress: tty ? (n, all, what = 'Fetching') => process.stderr.write(n === all ? '\r\x1b[K' : `\r${what} ${n}/${all}`) : undefined })
  const groups = r.groups.filter((g) => !one || g.numbers.includes(one)).sort((a, b) => (a.level === b.level ? b.numbers.at(-1) - a.numbers.at(-1) : a.level === 'same' ? -1 : 1))
  const same = groups.filter((g) => g.level === 'same')
  if (values.json) console.log(JSON.stringify({ repo, read: r.read, groups }, null, 2))
  else {
    const extra = same.reduce((n, g) => n + g.numbers.filter(Boolean).length, 0)
    if (mine) console.log(same.length ? `Somebody may already be doing this in ${repo}\n` : `None of ${count(r.read, 'open pull request')} in ${repo} does what your branch does.`)
    else if (one) console.log(same.length ? `#${one} may have twins in ${repo}\n` : `#${one} has no twin among ${count(r.read, 'open pull request')}.`)
    else console.log(`${count(r.read, 'open pull request')} read in ${repo}. ${same.length ? `${extra} of them do the work of another one, in ${count(same.length, 'group')}.\n` : 'No twins found.'}`)
    const show = (g) => {
      for (const n of g.numbers.filter(Boolean)) console.log(row(n))
      const why = [...new Set(g.pairs.filter((p) => !one || p.a === one || p.b === one).flatMap((p) => p.why))]
      console.log(paint('dim', `          ${why.slice(0, 2).join('; ')}\n`))
    }
    same.forEach(show)
    const rest = groups.filter((g) => g.level !== 'same')
    if (rest.length) {
      console.log('Close the same issue in different places, so they may belong together\n')
      rest.forEach(show)
    }
    if (r.left) console.log(`${count(r.left, 'pull request')} could not be read or change nothing.`)
  }
  process.exitCode = same.length ? 1 : 0
} catch (e) {
  fail(e.message.split('\n')[0])
}
