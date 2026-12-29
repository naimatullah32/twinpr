/* Decides whether two pull requests do the same work. Only looks at what they say they close and what they change. */

/** Files that nearly every pull request touches say nothing. */
const NOISE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|cargo\.lock|go\.sum|poetry\.lock|uv\.lock|composer\.lock|gemfile\.lock|change(log|s)(\.\w+)?|contributors(\.\w+)?|\.all-contributorsrc)$|(^|\/)(\.changeset|__snapshots__|changelog(\.d|s)?|news|dist|vendor)\/|\.(snap|min\.js|map|lock|svg|png)$/i

/** "Fixes #12", "closes owner/repo#12" and the full address, all as owner/repo#12. */
export function issuesOf(pr, repo) {
  const text = `${pr.title}\n${pr.body ?? ''}`.replace(/<!--[\s\S]*?-->/g, '')
  const out = new Set()
  const add = (where, n) => Number(n) !== pr.number && out.add(`${(where ?? repo).toLowerCase()}#${Number(n)}`)
  // After "Fixes #1" more can follow: ", #2 and #3".
  for (const [, list] of text.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+((?:(?:,|and|&|\s)*(?:https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+|(?:[\w.-]+\/[\w.-]+)?#\d+))+)/gi))
    for (const m of list.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)|([\w.-]+\/[\w.-]+)?#(\d+)/g)) add(m[1] ?? m[3], m[2] ?? m[4])
  // "fix(ui): something (#12)" in the title.
  for (const [, n] of pr.title.matchAll(/#(\d+)\b/g)) add(undefined, n)
  return out
}

const tidy = (s) => s.replace(/\s+/g, ' ').trim()
const telling = (s) => s.length > 6 && /[a-z]{3}/i.test(s) && !/^(import|from|use|using|#include|return;?$|\*|\/\/|#)/.test(s)

/** Turns the text of "git diff --unified=0" into what was taken out, what was put in, and where. */
export function readDiff(text) {
  const files = new Map()
  let f
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const path = / b\/(.+)$/.exec(line)?.[1] ?? ''
      f = NOISE.test(path) ? undefined : { path, removed: [], added: [], places: [] }
      if (f) files.set(path, f)
    } else if (!f || /^(---|\+\+\+) /.test(line)) continue
    else if (line.startsWith('new file mode')) f.fresh = true
    else if (line.startsWith('@@')) {
      const m = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@ ?(.*)$/.exec(line)
      if (m?.[1]) f.places.push(tidy(m[1]))
    } else if (line[0] === '-' && telling(tidy(line.slice(1)))) f.removed.push(tidy(line.slice(1)))
    else if (line[0] === '+' && telling(tidy(line.slice(1)))) f.added.push(tidy(line.slice(1)))
  }
  return [...files.values()]
}

const shared = (a, b) => {
  const set = new Set(b)
  return [...new Set(a)].filter((x) => set.has(x))
}
/** How much of the smaller one is also in the other. */
const part = (a, b) => (a.length && b.length ? shared(a, b).length / Math.min(new Set(a).size, new Set(b).size) : 0)
const isTest = (p) => /(^|[/._-])(tests?|specs?|__tests__|e2e|fixtures?|docs?)([/._-]|$)/i.test(p)
const words = (s) => [...new Set(s.toLowerCase().replace(/^\W*(\w+)(\([^)]*\))?!?:/, ' ').replace(/#\d+/g, ' ').match(/[a-z][a-z0-9]{2,}/g) ?? [])].map((w) => w.replace(/(ing|ed|es|s)$/, '')).filter((w) => !/^(the|and|for|with|when|from|into|not|add|fix|use|support|update|make|allow|this|that)$/.test(w))

/**
 * Compares two pull requests: { number, title, issues, files, commits }.
 * Undefined if they have nothing to do with each other.
 */
export function compare(a, b, common = new Set()) {
  // One is built on top of the other.
  if (a.commits?.some((c) => b.commits?.includes(c))) return
  if (/\b(back-?port|cherry-?pick|forward-?port|revert)\b/i.test(a.title) !== /\b(back-?port|cherry-?pick|forward-?port|revert)\b/i.test(b.title)) return
  const issues = shared([...a.issues], [...b.issues])
  const pathsA = a.files.map((f) => f.path)
  const pathsB = b.files.map((f) => f.path)
  const both = shared(pathsA, pathsB)
  const source = both.filter((p) => !isTest(p))
  const pick = (pr, key) => pr.files.filter((f) => both.includes(f.path)).flatMap((f) => f[key].map((x) => `${f.path}\0${x}`))
  const all = (pr, key) => pr.files.filter((f) => !isTest(f.path)).flatMap((f) => f[key]).filter((x) => !common.has(x))
  const removed = shared(pick(a, 'removed'), pick(b, 'removed'))
  const added = shared(all(a, 'added'), all(b, 'added'))
  const same = part(all(a, 'added'), all(b, 'added'))
  // A small pull request that sits inside a much larger one is not the same work, unless the titles say so.
  const size = Math.max(new Set(all(a, 'added')).size, new Set(all(b, 'added')).size)
  const large = size ? added.length / size : 0
  const gone = part(all(a, 'removed'), all(b, 'removed'))
  // Two plugins for two services look alike, and each adds a file with a name of its own.
  const fresh = (pr) => pr.files.filter((f) => f.fresh && !isTest(f.path)).map((f) => f.path)
  const apart = fresh(a).length > 0 && fresh(b).length > 0 && !shared(fresh(a), fresh(b)).length
  const place = shared(pick(a, 'places'), pick(b, 'places'))
  const [wa, wb] = [words(a.title), words(b.title)]
  const said = shared(wa, wb).length
  const titles = said / Math.max(wa.length, wb.length, 1)

  const why = []
  if (issues.length) why.push(`both close ${issues.join(', ')}`)
  if (added.length >= 3 && same >= 0.3) why.push(`${added.length} new lines are the same`)
  if (removed.length) why.push(`both replace the same ${removed.length === 1 ? 'line' : `${removed.length} lines`} in ${removed[0].split('\0')[0]}`)
  else if (place.length) why.push(`both change ${place[0].split('\0')[1].slice(0, 50)} in ${place[0].split('\0')[0]}`)
  else if (source.length) why.push(`both change ${source[0]}`)

  let level
  if (issues.length) level = source.length || same >= 0.3 ? 'same' : 'issue'
  else if (apart && same < 0.8) return
  // One person rarely does the same work twice, except to open it again.
  else if (a.author && a.author === b.author) level = same >= 0.8 && large >= 0.5 && titles >= 0.4 ? 'same' : undefined
  else if (added.length >= 5 && same >= 0.6 && (large >= 0.2 || titles >= 0.4)) level = 'same'
  else if (added.length >= 3 && same >= 0.3 && (titles >= 0.4 || (gone >= 0.5 && large >= 0.2))) level = 'same'
  else if (removed.length && gone >= 0.5 && titles >= 0.4 && said >= 3) level = 'same'
  if (!level) return
  return { a: a.number, b: b.number, level, why, score: issues.length * 2 + same + gone + titles / 2 }
}

/** Lines that many pull requests bring along say nothing: generated code, or a fix that everybody copied into their branch. */
export function commonLines(pulls, many = 4) {
  const seen = new Map()
  for (const p of pulls) for (const line of new Set((p.files ?? []).flatMap((f) => [...f.added, ...f.removed]))) seen.set(line, (seen.get(line) ?? 0) + 1)
  return new Set([...seen].filter(([, n]) => n >= many).map(([line]) => line))
}

/** Puts pull requests that are twins of each other into one group. */
export function groups(pairs) {
  const out = []
  for (const p of [...pairs].sort((x, y) => y.score - x.score)) {
    const fits = out.filter((g) => g.numbers.has(p.a) || g.numbers.has(p.b))
    const g = fits[0] ?? { numbers: new Set(), pairs: [] }
    if (!fits.length) out.push(g)
    for (const other of fits.slice(1)) {
      other.numbers.forEach((n) => g.numbers.add(n))
      g.pairs.push(...other.pairs)
      out.splice(out.indexOf(other), 1)
    }
    g.numbers.add(p.a).add(p.b)
    g.pairs.push(p)
  }
  return out.map((g) => ({ numbers: [...g.numbers].sort((x, y) => x - y), pairs: g.pairs, level: g.pairs.some((p) => p.level === 'same') ? 'same' : 'issue' }))
}
