<p align="center"><img src="docs/logo.svg" width="84" alt=""></p>
<h1 align="center">TwinPR</h1>
<p align="center">Finds open pull requests that do the same work.</p>
<p align="center"><a href="https://github.com/naimatullah32/twinpr/actions/workflows/test.yml"><img src="https://github.com/naimatullah32/twinpr/actions/workflows/test.yml/badge.svg" alt="tests"></a></p>

Somebody reports a bug. Within a day three people, or their AI agents, send a fix. Nobody looked whether there was one already, and the maintainer reads all three.

TwinPR reads the open pull requests of a project and shows which ones do the work of another one, and why it thinks so.

![TwinPR shows groups of pull requests that do the same work](docs/screen.png)

## Use it

You need Node 20.12 or newer, and git. If you have the [GitHub CLI](https://cli.github.com), TwinPR uses your login.

```sh
git clone https://github.com/naimatullah32/twinpr
```

**As a maintainer:**

```sh
node twinpr/src/cli.js owner/repo                # all groups
node twinpr/src/cli.js owner/repo 123            # the twins of one
```

**As a contributor, before you start and before you send:**

```sh
node twinpr/src/cli.js owner/repo --issue 45     # who is working on this?
cd your-clone && node ../twinpr/src/cli.js       # does somebody already do what my branch does?
```

It only reads. It writes no comments, puts no labels and closes nothing. There is no AI in it, and no key to pay for.

## How it decides

Two pull requests are twins if they

- close the same issue and change the same files, or
- add mostly the same lines, or
- replace the same lines, with titles that say the same

It leaves out what only looks alike: pull requests built on top of each other, backports, two plugins for two services, lockfiles, generated code, and lines that many pull requests have in common.

## What it found

On 29 December 2026, among the newest open pull requests:

| Project | Read | Do the work of another one |
| --- | ---: | ---: |
| Hoppscotch | 300 | 64, in 23 groups |
| Excalidraw | 400 | 59, in 25 groups |
| Storybook | 300 | 8, in 4 groups |
| Uptime Kuma | 155 | 7, in 3 groups |
| Astro | 149 | 2, in 1 group |
| immich | 220 | none |

34 of the pairs in these were found by their code alone, with no issue in common. Judged one by one by title and changed files, 32 are clearly the same work.

**It misses many.** Of 15 pull requests that were closed after a comment with "duplicate of" in OpenCode, Langfuse and Storybook, it found a twin for 5. It can not find one that was already merged, or that fixes the same thing in another place. So a find is worth a look, and no find is no promise.

## Limits

- GitHub gives at most the newest 1,000 pull requests
- The first run fetches the pull requests with git, which takes from seconds to a few minutes. They are kept in `~/.cache/twinpr`
- Pull requests with more than 150 files are compared by their issues only

## Others

[Kanteishi](https://github.com/ChinmayMhatre/Kanteishi) compares pull requests with language models and needs keys for three services. [Jinx](https://arxiv.org/abs/2612.07624) is a research project on the same problem.

MIT licence.
