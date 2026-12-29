import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { compare, findTwins, groups, issuesOf, readDiff } from '../src/index.js'

const made = []
const temp = () => made[made.push(mkdtempSync(join(tmpdir(), 'twinpr-'))) - 1]
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5 })))

const issues = (title, body = '') => [...issuesOf({ number: 1, title, body }, 'Me/App')]
test('reads which issues a pull request closes', () => {
  assert.deepEqual(issues('x', 'Fixes #12, #13 and #14. See #99'), ['me/app#12', 'me/app#13', 'me/app#14'])
  assert.deepEqual(issues('x', 'closes: https://github.com/Other/Lib/issues/7'), ['other/lib#7'])
  assert.deepEqual(issues('x', 'Resolves other/lib#8'), ['other/lib#8'])
  assert.deepEqual(issues('fix(ui): something (#5)'), ['me/app#5'])
  assert.deepEqual(issues('x', '<!-- Fixes #123 --> relates to #4, prefix #6'), [])
  assert.deepEqual(issues('x', 'fixes #1'), [])
})

const change = (path, removed, added, more = {}) => ({ path, removed, added, places: [], ...more })
const pr = (number, title, files, more = {}) => ({ number, title, author: `user${number}`, issues: new Set(), files, commits: [`c${number}`], ...more })
const level = (a, b) => compare(a, b)?.level
const FIX = ['const ratio = width / height', 'if (!height) return 0', 'return clamp(ratio, 0, 10)', 'logger.debug(ratio)', 'cache.set(key, ratio)']

test('the same issue in the same file is the same work', () => {
  const on = { issues: new Set(['me/app#5']) }
  const r = compare(pr(1, 'Fix ratio', [change('src/a.js', ['old line here'], ['one way'])], on), pr(2, 'Zero height', [change('src/a.js', ['old line here'], ['other way'])], on))
  assert.deepEqual([r.level, r.why], ['same', ['both close me/app#5', 'both replace the same line in src/a.js']])
  assert.equal(level(pr(1, 'Docs', [change('docs/a.md', [], ['text'])], on), pr(2, 'Code', [change('src/a.js', [], ['code'])], on)), 'issue')
})

test('finds the same code without an issue', () => {
  assert.equal(level(pr(1, 'Guard ratio', [change('src/a.js', [], FIX)]), pr(2, 'No crash', [change('src/a.js', [], FIX)])), 'same')
})

test('finds the same line changed for the same reason', () => {
  const a = pr(1, 'fix(a11y): raise contrast of palette hints', [change('p.scss', ['color: var(--gray-5);'], ['color: var(--gray-8);'])])
  assert.equal(level(a, pr(2, 'fix: improve palette hint contrast', [change('p.scss', ['color: var(--gray-5);'], ['color: #444;'])])), 'same')
  assert.equal(level(a, pr(3, 'feat: new theme picker', [change('p.scss', ['color: var(--gray-5);'], ['color: var(--theme);'])])), undefined)
})

test('is quiet about what only looks alike', () => {
  const plugin = (n, name) => pr(n, `feat: add ${name} notification provider`, [change(`src/${name}.js`, [], [...FIX, `const url = "${name}"`, `send("${name}")`, `title: "${name}"`], { fresh: true })])
  assert.equal(level(plugin(1, 'alpha'), plugin(2, 'beta')), undefined)
  const work = pr(1, 'Guard ratio', [change('src/a.js', [], FIX)])
  assert.equal(level(work, pr(2, 'Part two', [change('src/a.js', [], FIX)], { commits: ['c1', 'c2'] })), undefined, 'built on top of it')
  assert.equal(level(work, pr(2, '[v2 backport] Guard ratio', [change('src/a.js', [], FIX)])), undefined)
  assert.equal(level(work, pr(2, 'Rewrite', [change('src/a.js', [], [...FIX, ...Array.from({ length: 60 }, (_, i) => `const line${i} = make(${i})`)])])), undefined, 'a small one inside a large one')
  assert.equal(level({ ...work, author: 'ann' }, pr(2, 'Other part', [change('src/a.js', [], FIX)], { author: 'ann' })), undefined)
})

test('reads a diff, and leaves out lockfiles and lines that say nothing', () => {
  const files = readDiff('diff --git a/src/a.js b/src/a.js\nindex 1..2 100644\n--- a/src/a.js\n+++ b/src/a.js\n@@ -4 +4,3 @@ function ratio() {\n-  const  old = 1\n+  const fresh = 2\n+}\n+import x from "y"\ndiff --git a/yarn.lock b/yarn.lock\n--- a/yarn.lock\n+++ b/yarn.lock\n@@ -1 +1 @@\n-something old\n+something new\ndiff --git a/n.js b/n.js\nnew file mode 100644\n@@ -0,0 +1 @@\n+const added = 1\n')
  assert.deepEqual(files, [{ path: 'src/a.js', removed: ['const old = 1'], added: ['const fresh = 2'], places: ['function ratio() {'] }, { path: 'n.js', fresh: true, removed: [], added: ['const added = 1'], places: [] }])
})

test('joins pairs into groups', () => {
  const g = groups([{ a: 1, b: 2, level: 'same', score: 3 }, { a: 5, b: 6, level: 'issue', score: 2 }, { a: 3, b: 4, level: 'same', score: 1 }, { a: 2, b: 3, level: 'issue', score: 0.5 }])
  assert.deepEqual(g.map((x) => [x.numbers, x.level]), [[[1, 2, 3, 4], 'same'], [[5, 6], 'issue']])
})

test('works on a real repository with pull request branches', async () => {
  const origin = temp()
  process.env.TWINPR_CACHE = temp()
  const git = (...a) => {
    const r = spawnSync('git', ['-C', origin, '-c', 'user.name=A', '-c', 'user.email=a@b.c', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  const save = (path, text) => {
    mkdirSync(dirname(join(origin, path)), { recursive: true })
    writeFileSync(join(origin, path), text)
    git('add', '-A')
    git('commit', '-qm', path)
  }
  git('init', '-q', '-b', 'main')
  git('config', 'uploadpack.allowFilter', 'true')
  git('config', 'uploadpack.allowAnySHA1InWant', 'true')
  save('src/a.js', 'function ratio() {\n  return width / height\n}\n')
  const open = (n, path, text) => {
    git('checkout', '-q', '-B', 'work', 'main')
    save(path, text)
    git('update-ref', `refs/pull/${n}/head`, 'work')
    git('checkout', '-q', 'main')
  }
  open(1, 'src/a.js', 'function ratio() {\n  return height ? width / height : 0\n}\n')
  open(2, 'src/a.js', 'function ratio() {\n  if (!height) return 0\n  return width / height || 0\n}\n')
  open(3, 'src/b.js', 'export const other = 1\n')
  save('src/c.js', 'main goes on\n')
  const pulls = [1, 2, 3, 4].map((number) => ({ number, title: `Change ${number}`, body: number < 3 ? 'Fixes #9' : '', author: `u${number}` }))
  const r = await findTwins('me/app', pulls, { url: `file://${origin.replaceAll('\\', '/').replace(/^(?=[A-Z]:)/i, '/')}` })
  assert.deepEqual([r.groups.map((g) => g.numbers), r.read, r.left], [[[1, 2]], 3, 1])
  assert.match(r.pairs[0].why.join(), /both close me\/app#9.*both replace the same line in src\/a\.js/)
})

test('the command explains wrong input', () => {
  const run = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), ...a], { encoding: 'utf8', cwd: temp() })
  assert.equal(run('--help').status, 0)
  assert.match(run('nonsense').stderr, /owner\/repo/)
  assert.match(run('a/b', 'x').stderr, /must be a number/)
  assert.match(run().stderr, /not a clone/)
})
