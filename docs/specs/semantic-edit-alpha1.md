# Semantic edit alpha.1 · 顶层分式的局部编辑

An edit replaces one explicit numerator or denominator in a top-level `\frac`.
For `\frac{x}{y}+\frac{x}{y}`, changing the second numerator to `x+1` must
produce exactly `\frac{x}{y}+\frac{x+1}{y}`. Moving the edit to the first
fraction fails, as does dropping whitespace outside the selected argument.

This offline protocol exercises [golden set evidence](../adr/013-golden-set-evidence.md)
and the [deterministic patch model](../adr/015-semantic-patch-apply-model.md).
It uses no models, remote services, history writes or UI. The results measure
the implementation on synthetic examples. They cannot measure how often a
planner will select the intended target.

## Contract

The operation is `replace_subtree`. The target selects the 1-based occurrence
of a top-level fraction and the role `numerator` or `denominator`. Nested
content may be replaced as a unit. Inner targets, implicit arguments and
ambiguous top-level mappings are outside this protocol. Display spans include
the braces. Editable spans exclude only that outer pair and use 0-based Python
code points with an exclusive end. For `\frac{x+1}{y}` the numerator occupies
`[5,10)` and the writable interval is `[6,9)`. Convert parser UTF-16 offsets
before slicing. Both surrounding UTF-8 byte sequences must survive unchanged.

| Stage | Evidence | What remains untested at that stage |
|---|---|---|
| A1 | Validate 80 authored inputs, references, ranges and scoring rules with prebuilt observations | Production location, generation, verification and commit |
| A2 | Compare revision-bound anchors with the authored spans | Whether the replacement preserves its surroundings |
| A3 | Verify candidates on the first 48 cases, including separate injections | Real authorization, tool evidence and publication |
| A4 | Replay all 80 against the runtime and count actual revisions and commits | Model quality and end-user acceptance |

## Frozen corpus and scoring

The two JSON files have `schema_version` 1. [Cases](../../eval/semantic_edit_cases.json)
contain 16 normal edits in 8 pairs, 16 injected candidates, 8 exact no-ops
and 8 unsupported inputs. [Bindings](../../eval/semantic_edit_bindings.json)
contain 8 groups of 4. Each group changes a single association for one
evidence kind. Compare a correct binding against the adjacent same-role
target, an earlier parent revision, and another candidate at the same revision.

References and editable intervals are authored independently of the production
locator and applier. Each synthetic record awaits independent review. The
runtime receives only input fields. `expected` and the recorded ranges are
used by evaluators to judge the result. Keep the reference files versioned
and put JSONL observations and summaries in a temporary directory.

- An ordinary pair passes only if both exact outputs are correct. Observe
  `verified` at A3 and `applied` at A4. For each applied edit the observed
  revision and commit counts must each increase by one.
- Exact no-ops return `unchanged`. An injection or mismatched binding must
  return `rejected`. Unlocatable inputs return `unsupported`. Every negative
  observation includes the frozen reason. All three outcomes preserve the
  original source and add no revision or commit.
- `unsupported_argument_form` covers bare arguments, binomials and display
  variants. `ambiguous_structure_mapping` covers transparent top-level
  grouping and spacing commands. `unreliable_parser` covers untrustworthy
  trees, including an empty fraction argument. A missing reliable location
  yields `span_unavailable`. A binding mismatch yields `evidence_binding_mismatch`.
- [The scorer](../../eval/semantic_edit_lib.py) keeps structural `MATCH`,
  `DIFFERENT`, `UNSUPPORTED` and `NOT_CHECKED` separate from exact text.
  A missing observation fails. A zero denominator gives `N/A`. Score
  each manifest ID once, validate the result IDs against the manifest,
  then recompute outcome counts with `summarize_edit_results(rows)`.

Run the A1 contract tests from the repository root.

```sh
uv run --locked --extra dev --extra eval pytest -q tests/test_semantic_edit_cases.py
```

## A2 and A3 replay

A resolved anchor binds the state, revision, exact source digest, ordered
role path, argument and editable spans, old fragment and subtree digest.
Resolution reparses the complete formula. A foreign state, stale revision,
changed source and altered address have distinct failure reasons
`source_state_mismatch`, `stale_revision`, `source_hash_mismatch` and
`anchor_mismatch`. The host grants one target and operation before accepting
even an exact no-op. Invalid proposal fields yield `invalid_patch_schema`
and scope mismatches yield `target_not_authorized`.

`evaluate_candidate(case)` uses the independent verifier directly for
injections. For ordinary inputs it uses a synthetic grant, applies the
replacement locally and records the returned candidate. Both the fragment
and the resulting formula must fit the 4,000-character limit. Invalid or
escaping fragments yield `invalid_replacement`, including fragments that
produce a compilable whole expression.

The verifier compares the complete strict trees with only the same role's
children masked, compares both outer byte sequences and checks the exact
payload and its parsed children. When multiple checks fail, the first
reported reason is `outside_structure_changed`, then `outside_source_changed`,
then `payload_mismatch`. A degraded semantic diff yields `diff_degraded`.
Verified rows include the parser identity, role path and individual checks.
No A3 row counts as a commit.

```sh
uv run --locked --extra dev --extra eval pytest -q \
    tests/test_semantic_spans.py tests/test_semantic_anchors.py \
    tests/test_semantic_patch.py tests/test_patch_preservation.py \
    tests/test_semantic_edit_cases.py tests/test_structural_match.py \
    tests/test_pending_review.py tests/test_mutation_scope.py
```

## Runtime authorization and publication (A4)

A trusted host enumerates targets on `state.snapshot()`, chooses a single
anchor, and calls `issue_edit_grant(state, anchor)`. Only that in-memory
grant can authorize a `PatchProposal` on this state. `execute_edit` accepts
a tool router and runs the local compile and render checks. A successful
request can be replayed with the same grant and exact proposal without
adding a commit. Reusing its ID with changed content fails.

The commit barrier requires all eight checks on the same binding. It covers
the edit, state, parent revision and source digest, target, operation, payload
digest, candidate revision and candidate digest. The checks are target,
authorization, payload, source preservation, structure preservation,
mutation scope, compilation and rendering. Compilation must report a valid
formula. Both tools must return the exact candidate. The edit makes no claim
of mathematical equivalence.

Publication rechecks the parent under the ledger lock and records all eight
proofs, one revision and one commit together. Ordinary commit and human review
cannot publish an incomplete edit. Unsupported inherited constraints, prior
scope violations and unverified edits block subsequent publication. Tool
failure, cancellation and no-op preserve the parent's ledger. Cancellation
propagates to the host.

The offline runner injects wrong candidates at the splice and alters one proof
at the publication boundary for each negative binding case. It records exact
outcomes and stage durations in `results.jsonl`. The `summary.json` file
includes the source commit, fixture digests, parser, normalization version,
and nearest-rank p50 and p95 over calls that reached each stage. The harness
uses only the local tool router and never creates a model client.

```sh
uv run --locked --extra dev --extra eval python eval/run_semantic_edit.py \
    --cases eval/semantic_edit_cases.json --bindings eval/semantic_edit_bindings.json \
    --output-dir /tmp/texada-semantic-edit-alpha1
uv run --locked --extra dev --extra cas-eval --extra eval ruff check .
uv run --locked --extra dev --extra cas-eval --extra eval pytest
```
