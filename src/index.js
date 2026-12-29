import { commonLines, compare, groups, issuesOf, readDiff } from './compare.js'
import { diff, fetchPulls, openPulls, outline } from './github.js'
export { compare, groups, issuesOf, readDiff, openPulls }

const each = async (list, f, wide = 6) => {
  const queue = [...list]
  await Promise.all(Array.from({ length: wide }, async () => {
    while (queue.length) await f(queue.shift())
  }))
}
/** A pull request that changes hundreds of files shares files with everybody. */
const HUGE = 150

/** Compares pull requests with each other, or only with `mine`. */
export async function findTwins(repo, pulls, { mine, url, onProgress } = {}) {
  const { dir, numbers } = await fetchPulls(repo, pulls.map((p) => p.number), { url, onProgress })
  const all = pulls.filter((p) => numbers.includes(p.number)).map((p) => ({ ...p, issues: issuesOf(p, repo) }))
  await each(all, async (p) => Object.assign(p, await outline(dir, `refs/pull/${p.number}`)))
  const usable = all.filter((p) => p.from && p.paths.length)
  const pairs = []
  const list = mine ? usable.map((p) => [mine, p]) : usable.flatMap((a, i) => usable.slice(i + 1).map((b) => [a, b]))
  // The content is only needed where two of them touch the same file or issue.
  const wanted = new Map()
  const near = list.filter(([a, b]) => {
    const files = a.paths.length <= HUGE && b.paths.length <= HUGE ? a.paths.filter((x) => b.paths.includes(x)) : []
    const issue = [...a.issues].some((i) => b.issues.has(i))
    if (!files.length && !issue) return false
    for (const p of [a, b]) wanted.set(p, true)
    return true
  })
  let n = 0
  await each([...wanted.keys()].filter((p) => !p.files), async (p) => {
    p.files = p.paths.length <= HUGE ? readDiff(await diff(dir, p.from, `refs/pull/${p.number}`, p.paths)) : p.paths.map((path) => ({ path, removed: [], added: [], places: [] }))
    onProgress?.(++n, wanted.size, 'Reading')
  })
  const common = commonLines([...wanted.keys()].filter((p) => p !== mine))
  for (const [a, b] of near) {
    const r = compare(a, b, common)
    if (r) pairs.push(r)
  }
  return { pairs, groups: groups(pairs), read: usable.length, left: pulls.length - usable.length }
}
