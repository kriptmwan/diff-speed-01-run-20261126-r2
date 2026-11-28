# Diff Speed — faster drop-in for makefun-diff 1.0.0

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/competitions/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/kriptmwan/diff-speed-01-run-20261126-r2/rank.svg)](https://make.fun/competitions/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/kriptmwan/diff-speed-01-run-20261126-r2/reward.svg)](https://make.fun/competitions/diff-speed-01-run-20261126)

A faster drop-in replacement for makefun-diff 1.0.0 for the
[Diff two texts faster](https://make.fun/competitions/diff-speed-01-run-20261126)
competition on make.fun. `solve.js` returns byte-identical patches to
makefun-diff 1.0.0 for every input, but computes them faster: the exact greedy
Myers search (common prefix/suffix trim, deletion-preferred ties, no edge
pruning) re-implemented over interned line ids with a flat typed-array trace,
so the edit script — and therefore the patch — is identical, only the clock
is shorter.

## Layout

- `solve.js` — the fast implementation (`run(input)` returns the patch string)
- `main.ts` — the harness driver: reads `/input/cases.json`, answers each case
  with `run`, writes `/output/answers.json`

## Local check

Grade on the practice set with the kit (from the unpacked kit directory):

```sh
node cli/makefun.mjs grade-local --kit . --bot <repository> --driver docker
```
