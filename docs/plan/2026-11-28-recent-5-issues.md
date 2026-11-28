# Fix plan — 5 most recent open issues (2026-11-28)

Branch: `fix/recent-issues-4250-4247-4237-4233-4221`
Decision (user): fix all 5 independently; do not look at the existing PRs (#4251, #4248, #4238, #4234/#4246, #4228).
Do not push. User reviews before PR.

## Commit scope (user decision 2026-11-28)
Commit only the three fixes judged stronger than the open PRs; #4250 and #4247 stay uncommitted (equivalent to #4251 / #4248).
- [x] Commit 1 — #4233 non-null / parenthesized receivers (vs #4234, #4246)
- [x] Commit 2 — #4237 cast receivers (vs #4238)
- [x] Commit 3 — #4221 incremental importee drift (vs #4228)
- [ ] File new issue: TS↔JS cross-language imports produce no IMPORTS/CALLS edges

## Issues

| # | Area | Summary |
|---|---|---|
| 4250 | TS type binding | `new X() satisfies T` / `(new X())` initializer binds no constructor type |
| 4247 | Python detect-changes | OOM in `findBrokenKeywordCalls -> definitionIndex -> walkPythonScopes` |
| 4237 | TS receivers | `(x as Svc).run()`, `(<Svc>x).run()`, `(x as Svc)?.run()` produce no CALLS edge |
| 4233 | TS receivers | `s!.run()`, `(s).run()` produce no CALLS edge |
| 4221 | incremental analyze | dropped Express mount + import → stale Route row → reconciliation fails |

## TODO

- [x] Install deps (root, gitnexus-shared, gitnexus) — npm 11 blocked native scripts; ran `npm rebuild` for tree-sitter/ladybug/esbuild. NOTE: integration tests use dist/ worker → `npm run build` after src edits
- [x] #4250 — read TS query.ts constructor type-binding patterns; add satisfies/parenthesized; fixture + test
- [x] #4233 — read receiver capture + synthesizeReceiverChainCapture; unwrap `!` / parens; fixture + test
- [x] #4237 — cast receivers bind cast target type (not operand type); fixture + test
- [x] #4247 — reproduce on a synthetic Python file; find the loop/blow-up in walkPythonScopes; fix; regression test
- [x] #4221 — reproduce with integration test; extend incremental write set; test
- [x] Validate: tsc --noEmit, eslint on changed files, targeted vitest, unit suite (remaining failures identical on clean main)
- [x] Ask user to review; commit only after approval (approved for #4233, #4237, #4221)

## Progress notes

- #4250: added satisfies_expression + parenthesized_expression constructor patterns in typescript/query.ts. Repro: sat/par now -> Svc.run.
- #4233: new typescript/receiver-unwrap.ts (peel `!`/parens to bare identifier/this); captures.ts re-anchors @reference.receiver. Repro f1/f4/f5 now -> Svc.run.
- #4247: ROOT CAUSE type-imports.ts walkPythonScopes TARGET_WRAPPERS branch passed whole `entry` as `extra` → child entries got wrapper's node/depth → infinite re-push. Fix: forward only kind/statement. Test python-scope-walk-targets.test.ts (fails 7/7 before, passes after). Existing 184 tests pass.
- #4237 (user chose: generalize Java toggle): contract `stripReceiverCastExpressions` boolean → `ReceiverCastStripper` hook (+`requireCastType`). Java = existing `stripCastWrappers` (unchanged behavior). TS = new typescript/receiver-cast.ts `stripTsReceiverCast`. Unit 24 tests; all 163 resolver integration files pass.
- #4221 (user chose: rewrite importees when identity rows drift): lbug-adapter `queryImporteesBatch`; write-reconciliation `filesWithIdentityDrift` (same identity fields as reconcile); run-analyze BFS over pre-run importees (depth ≤ 4, same bound as importer BFS — one hop was NOT enough: nested mount app→api→users failed). Integration test incremental-importee-route-drift.test.ts: 3/4 fail without fix, 4/4 pass with. CLI repro passes. Unit mocks of lbug-adapter (run-analyze-fts-crash-marker / -fts-repair, repo-manager-reconcile) needed a `queryImporteesBatch` stub beside `queryImportersBatch`.

## Comparison with existing PRs (written after our fixes)

| Issue | Theirs | Verdict |
|---|---|---|
| #4250 / #4251 | identical 2 query patterns + fixture | equivalent; no claim of superiority |
| #4247 / #4248 | identical one-line fix + unit test | equivalent; ours adds with-as case and exact binding-set + kind/statement assertions |
| #4233 / #4234, #4246 | rewrite receiver text to operand text for any transparent wrapper; range stays on wrapper | ours: only when operand is bare identifier/`this`, re-anchors range + groupedNodes on operand. #4234 reuses shared unwrap (better reuse than our small local table) |
| #4237 / #4238 | AST-detects cast in captures, rewrites receiver text to Java-form `(Svc) x`, flips Java C-style toggle `true` for TS + new flag | theirs is structural (more robust detection); but flips the toggle the contract says not to flip, so Java classifier sees ALL TS `(`-receivers (verified: classifies `(fn)(x)` as cast to `fn`), and synthetic text `(Svc) x` becomes explicitReceiver.name for every pass. Ours: per-language hook, Java unchanged, TS classifier rejects non-casts — but ours is text-based (user's choice) |
| #4221 / #4228 | scans ALL persisted Route rows each incremental run, adds files whose route id→filePath changed | theirs: Route-only, catches any route drift regardless of imports, 1 query. Ours: generic identity drift for every node table, bounded to import-reachable files (≤4 hops); costs up to 31 table probes per 200-path chunk |

## No-PR issue search
- 238 open issues vs 600 PRs scanned.
- #2035 (XxlJob constant): ALREADY FIXED on main — both constant and literal detected as xxl-job-handler. Can be closed.
- #70 (aggregated object): original all-JS / all-TS pattern resolves on main. Uncovered NEW bug: TS↔JS cross-language imports produce no IMPORTS and no CALLS (verified via CLI). Not reported anywhere.
