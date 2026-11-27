# Diff two texts faster

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/sontv01034/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/sontv01034/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for make.fun's own `makefun-diff` 1.0.0, written for the
[Diff two texts faster](https://make.fun/bounty/diff-speed-01-run-20261126)
bounty. `solve.js` returns exactly the patch `makefun-diff` 1.0.0 returns for
every `{ old, new }` case — same Myers greedy search with deletion-preferred
ties, same prefix/suffix trim, same hunk format — and `main.ts` is the
harness driver that reads every case from `/input/cases.json` and writes
`/output/answers.json`.

## How it is faster

- Every line is interned to a small integer once per case, so every
  comparison inside the search is one integer compare instead of a string
  compare.
- The search keeps every diagonal's furthest point in one flat `Int32Array`
  and stores no path objects at all; the edit script is recovered by walking
  the rows back down with the same deletion-preferred choice the forward
  search made.
- Only the cone of diagonals around the finished path is searched: a
  diagonal's furthest point depends only on the previous row's neighbours,
  which lie one step closer to the finished diagonal, so the cone holds the
  same values the full search would. The cone is sized from a lower bound on
  the edit count (the lines that occur in only one text), and the full search
  runs if the guess ever falls short.
- The patch is built as an array of string chunks joined once, so no line is
  copied into a fresh string just to carry its op.

## Layout

- `solve.js` — the drop-in: `run(input)` returns `makefun-diff`'s patch.
- `main.ts` — the program the harness runs: `node /bot/main.ts`.
- `package.json` — `{ "type": "module" }`, so `solve.js` loads as an ES module.
- `LICENSE` — MIT.

## License

MIT. See [LICENSE](LICENSE).
