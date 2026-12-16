# TeXada Architecture

Source baseline: v0.4.1, built on the v0.4.0 Runtime Foundation.
Model-default update: 2026-09-12.
Single-checkpoint profile: 2026-10-13, [ADR-017](adr/017-minicpm-v47-single-checkpoint.md).
TeXada is an on-device, agent-driven structured math editor. It is not a LaTeX
input method with an LLM bolted on.

The v0.4-v1.0 layer vocabulary and scope are frozen in
[`architecture-freeze-v0.4.md`](architecture-freeze-v0.4.md). The bounded Agent
loop uses `FormulaState`, rather than Planner context or a local `latest_latex`
variable, as the authority for formula revisions.

TeXada has two model roles. The opt-in MiniCPM-V 4.7 profile serves both
from one `MiniCPM-V-4.7-1B` checkpoint through the same endpoint; see
[configuration and acceptance](minicpm-v47.md). The existing Ollama defaults are:

- `MiniCPM5-2B`: text generation, planning, and tool selection.
- `MiniCPM-V 4.6`: image understanding and formula OCR.

The source default changed to MiniCPM5-2B Q4_K_M on 2026-09-12. Existing saved
model settings remain in effect until changed. Upgrade to v0.4.1 for the
model compatibility fixes; [the local model comparison](local-model-benchmark-2026-09-12.md)
records the measurements collected before the installer release.

Parsing, validation, repair, diffing, rendering, and export are deterministic
software tools. In particular, `repair_tex` is not a model endpoint.

## Accepted Matrix Candidate Design

The 2026-11-06 matrix decision uses official v0.4.3 at
`6adcba0ab1540f2efb1bf78156783842001bc72c` as its evidence baseline.
Fourteen requests were replayed through the macOS arm64 package's backend
APIs and bundled llama-server with a real local Q4 model. All responses were
valid and committed, while three matrix results omitted the requested
tridiagonal pattern. Package identity, new run IDs, configuration, and
acceptance scope are recorded in ADR-018. Desktop interaction has a separate
acceptance step. [ADR-018](adr/018-parameterized-matrix-candidates.md)

The v0.4.4 release source includes this implementation. General, tridiagonal,
identity, zero, diagonal and upper/lower-triangular presets share a stateless parameterized
generator. General/tridiagonal descriptions use a bounded
natural-language recognizer. Original requests supply the authoritative
constraints. Candidates enter FormulaState, and independent checks inspect
supported dimensions, diagonals, indices, and zero entries. Constraint
evidence names the inspected revision and its coverage. Known mismatches
enter the existing rejection or human-review flow, while compile/render
evidence supports the revision crossing the Commit Barrier.

Issues #55, #56, and #57 cover the first matrix delivery. Issue #59 tracks sum
and integral fidelity separately. Issue #58 adds the five follow-up preset kinds.
The roadmap assigns this work to a bounded candidate slice after v0.4.3 and
the cross-cutting evidence track. It is included in v0.4.4 release source,
with final package records supplied in the release assets. [Delivery order and gates](iteration-roadmap-v0.4.1-to-v1.0.md#v043-后有界候选改进批次已接受设计具体发版待排期)

## Bounded Sum Transcription

The v0.4.4 release source recognizes finite indexed sums, explicit set
domains and indexed region-integral sums before symbol substitution. It keeps
unspecified bounds and integration measures implicit and returns a visible
clarification for missing or conflicting indices. The actual candidate receives
revision-bound `transcription_constraints` evidence, which the Commit Barrier
requires together with compile and render evidence. Supplemental context enters
the model/Planner path with unchecked source coverage recorded in the trace.
The released v0.4.3 failures remain regression counterexamples.
[ADR-019](adr/019-bounded-sum-transcription.md)

## System Overview

```text
Image / Keyboard
        |
        v
    OCR / Input
        |
        v
Formula Runtime (FormulaState / Revision / Ledger)
        |
        v
Configured MiniCPM Planner
        |
        +--> parse_tex
        +--> compile_tex
        +--> repair_tex (deterministic rules)
        +--> semantic_diff
        +--> render_math
        +--> export
        |
        v
Revision-bound Evidence
        |
        +----> Planner decides whether to call another tool
        |
        v
Commit Barrier -> Structured final formula
```

The primary loop remains `Planner → Tool → Observation → Planner`, and its
authoritative state belongs to the Formula Runtime. A tool observation
is evidence for one exact formula revision; it is not itself mutable state.
`SemanticDocument` remains the structural math representation within the
Semantic Layer. Natural language, OCR, and completion all converge on this
runtime; `/api/convert` remains a non-Agent compatibility route for older
clients.

| Product path | Model role | Agent loop |
|--------------|------------|------------|
| Natural language (`/api/agent`) | Deterministic candidate or configured model/Planner | Yes |
| Matrix presets (`/api/matrix`, v0.4.4 release source) | Shared deterministic matrix generator | FormulaState with compile/render and matrix constraint evidence |
| OCR (`/api/ocr`) | Vision candidate → shared Planner | Yes |
| Completion (`/api/complete`) | Rule/model candidate → shared Planner | Yes |
| Validation (`/api/validate`) | Deterministic local code | No model |

“Agentized” does not mean every request must spend a model inference. Before
MiniCPM5 is invoked, a deliberately narrow deterministic candidate engine may
recognize an explicit trailing LaTeX hint or an unambiguous structured pattern
such as `求k从1到n的k平方` or `Write the sum of u and f.`. The candidate still goes through `compile_tex` and
`render_math`, and both calls remain visible in the Agent trace. Invalid or
operator-drifting candidates fall back to the normal MiniCPM5 planner loop.
This preserves the Planner/Tool contract while making exact structured inputs
effectively instant.

Named theorems are one of those deterministic candidates. `core/glossary.py`
holds a curated term → standard-LaTeX table (格林/高斯/斯托克斯/贝叶斯/华里士/
泰勒…), and `DeterministicCandidateEngine._canonical_concept` serves it under the
existing `nl_canonical_concept` rule. Matching is deliberately exact: the input
must *be* the name after normalisation, so `格林公式和斯托克斯公式的区别`,
`泰勒展开式`, or a statement with parameters still reaches the planner. Every
entry carries its transcription source and must pass the KaTeX validator before
it is served; a failing entry falls back to the planner. `/api/convert` uses the
same lookup before inference.

OCR and completion do not become separate autonomous agents. Each first
produces a candidate, then the shared runtime executes `compile_tex` and gives
that real Observation to the sole MiniCPM5 planner. The planner can select
repair, diff, and render tools; the final runtime guard still compiles, repairs
when needed, and renders deterministically. All three responses expose the same
semantic document, semantic diff, trace, and stop reason fields.

The OCR input contract is deliberately narrow: one image contains one primary
formula. Page layout analysis and multi-formula segmentation are outside this
product path; users should crop a page or collage before recognition.

Two guard levels are intentionally combined rather than substituted:

```text
SymbolEngine
    -> MiniCPM5 Planner / TeX Tools
    -> Level 0 OperatorDriftGuard (operator presence/downgrade; retry on failure)
    -> Level 1 Semantic Diff (normalized structure, when a reference exists)
    -> Validator / Deterministic Fixer / Render
```

Level 0 combines the original fast SymbolEngine substring/rank check with
request-derived structural anchors. English requests can pin named operators,
Greek symbols, variable-specific subscripts, interval or matrix delimiters,
derivative order, and command argument shape. A failed anchor is fed back into
the bounded planner loop. If all planner turns still drift, the constrained
generation path gets one final attempt and is adopted only when every pinned
structure is satisfied. An unresolved candidate is returned as invalid and
uncommitted. For the narrow `integrand 在区域 D 上` integral form, a final
deterministic template may restore an authoritative SymbolEngine integral rank
after the planner returns prose, a full LaTeX document, or an empty retry.
Level 1 does not pretend that raw natural language is a reference AST: it runs
for explicit before/after formulas, repairs and edit operations where both
semantic documents exist.

## Agent Runtime

The runtime lives in `src/texada/agent/`.

- `MiniCPMModel.plan()` submits normal OpenAI function definitions.
- SGLang with `--tool-call-parser minicpm5` returns OpenAI `tool_calls`.
- Ollama and other local endpoints may return MiniCPM5's native XML directly.
  TeXada parses the official
  `<function name="..."><param name="...">...</param></function>` format.
- The runtime never introduces a second agent wire protocol.
- `agent_max_steps` defaults to 3. An identical repeated tool call and two
  consecutive tool errors trip a deterministic circuit breaker.
- Render mode values are normalized case-insensitively, and a successful
  `render_math` observation ends the planner loop immediately; the runtime
  guard still validates the final formula.
- A final runtime guard always compiles, repairs through `repair_tex` when
  needed, and renders the result even after a planner circuit breaker.
- Empty planner states, unresolved request anchors, and model inference
  failures return controlled invalid/uncommitted results rather than throwing
  service-level errors.
- Before every model request, the runtime reserves a bounded share of the API
  request window for validation and response delivery. A call that cannot fit
  returns `runtime_budget_exhausted` instead of overrunning the desktop bridge.
- `FormulaState` is the sole formula authority. Accepted candidates create
  append-only revisions; the Agent loop keeps no parallel `latest_latex` state.
- Tool evidence and trace observations name the revision they inspected.
- Planner Tool messages contain a bounded FormulaState/Semantic projection,
  never the complete Semantic Unit root tree.
- A revision is committed only when successful compile and render evidence both
  belong to that exact revision. Agent API responses expose `revision` and
  `committed`.
- `PlannerBackend` is a deliberately narrow code seam. The MiniCPM-V 4.7
  profile uses standard OpenAI tool calls; legacy MiniCPM5 XML stays supported.
- The Agent path reuses `SymbolEngine` and the extracted
  `OperatorDriftGuard`; it does not bypass the original anti-drift behavior.

Provider compatibility is measured per profile. The MiniCPM-V 4.7 profile adds
real API acceptance evidence; an arbitrary OpenAI-compatible model still needs
its own tool-call and mathematical-quality evaluation.

## TeX Tools

The tools live in `src/texada/tools/`. Each has one responsibility and an
independent test surface.

| Tool | Responsibility |
|------|----------------|
| `parse_tex` | Parse LaTeX into a semantic unit tree |
| `compile_tex` | Validate structure and run the local KaTeX compile check |
| `repair_tex` | Repair common syntax defects with deterministic local rules |
| `semantic_diff` | Compare fraction, root, operator, bounds and script units |
| `render_math` | Produce KaTeX HTML or highlighted LaTeX |
| `export` | Produce bare, inline, display or Markdown output |

## Semantic Units

`src/texada/semantic/` runs the pinned KaTeX 0.17.0 parser in a reusable,
in-process V8 context provided by `mini-racer`. It maps the KaTeX AST to the
smaller structures TeXada needs to reason about: fractions, roots, integrals,
summations, products, limits, scripts, groups, matrices, commands and symbols.
Malformed input and unsupported custom macros fall back to a tolerant recovery
parser, while preserving the KaTeX diagnostic. The adapter isolates KaTeX's
internal `__parse` API so a pinned-version upgrade has one test surface.
The same context also performs backend rendering and validation, with
`\placeholder` registered as a controlled `\square` macro on both Python and
browser paths. FastAPI closes the V8 context during lifespan shutdown so a
stopped sidecar does not leave a worker process behind.

Semantic diff paths describe units such as `denominator`, `lower_bound` and
`superscript`; they are not character offsets. Syntax repairs are recorded as
semantic `syntax` changes when a malformed group becomes valid.

The diff algorithm is a role-aware weighted ordered-tree edit:

1. Canonical subtree fingerprints prune semantically identical branches,
   including presentation-only spacing differences.
2. Unique mathematical roles such as `numerator`, `denominator`, `subscript`
   and `upper_bound` are matched before positional children.
3. Remaining ordered children use dynamic-programming alignment; edit costs
   are higher for fractions, roots, operators, scripts and environments.
4. The observation contains an edit script, weighted cost, normalized distance,
   semantic similarity and the same `[0, 1]` value as `reward`.

## Experimental CAS Capability Boundary

`src/texada/cas/` is an optional developer capability (introduced in v0.3.2,
still unregistered as of v0.3.8), not a seventh public TeX tool. It is not
imported by the Agent, API, desktop UI, or bundled sidecar. The default
release behavior and installer dependency set therefore remain unchanged.

The production direction is deliberately one-way:

```text
Pinned KaTeX AST → TeXada Semantic Unit → whitelist translator → SymPy core
```

Raw ANTLR/Lark LaTeX parsing appears only in evaluation probes. The translator
rejects any unit outside the declared scalar subset before starting a
comparison. Results separate status from evidence basis/grade and record
assumptions, exact finite witnesses, task seed, SymPy/policy versions, and
cache identity.

Potentially non-terminating work runs in one reusable spawned worker. Every task
resets SymPy's random seed; the parent enforces a deadline and a PID-based RSS
ceiling, then kills and recreates the worker after a violation. The
cross-platform policy does not rely on `RLIMIT_AS`.

`eval/cas_capabilities.yaml` is the machine-readable source of truth.
`docs/sympy-capability-matrix.md` is generated from it. No `algebra_check`
registration should occur until the supported matrix continues to observe zero
false verified results and the product exposure is reviewed separately.

## Deterministic Repair

`src/texada/core/repair.py` is the implementation behind `repair_tex`.
It wraps the existing `LaTeXFixer`, revalidates every candidate, and returns a
Semantic Diff describing what changed. It repairs bounded syntax problems such
as unbalanced braces and environments; it does not claim to reconstruct an
arbitrary mathematically wrong formula.

There is no TeX2TeX checkpoint, Transformers repair backend, repair-model
configuration, or third inference path in this product. A future model-repair
research project must live outside TeXada and may only return through an
explicit product decision, not through a dormant adapter.

## Endpoint And Desktop Layers

The local Ollama port is not fixed. The default is
`http://localhost:11434`, but users can change it with the Settings UI,
`~/.texada/config.json`, or `TEXADA_OLLAMA_HOST`.

The FastAPI address and the Ollama address are separate layers. `TEXADA_API_HOST:TEXADA_API_PORT` is where the desktop shell reaches TeXada's own `/api/*` routes. Release installers bundle this FastAPI backend as a PyInstaller sidecar and start it automatically when the API is not already reachable. `TEXADA_OLLAMA_HOST` is where the FastAPI backend reaches local model APIs and appends `/v1` internally. They should not be set to the same port unless a custom proxy intentionally combines both roles.

## Backend Modules

| Module | Responsibility |
|--------|----------------|
| `config.py` | Pydantic settings from `~/.texada/config.json` plus `TEXADA_` environment variables |
| `api.py` | FastAPI app factory and HTTP endpoints |
| `sidecar.py` | Packaged FastAPI entry point used by desktop installers |
| `agent/runtime.py` | MiniCPM5 planning and multi-step observation loop |
| `agent/protocol.py` | Official MiniCPM5 XML / OpenAI tool-call normalization |
| `runtime/formula.py` | Formula revisions, evidence ledger, Planner Projection, and Commit Barrier |
| `tools/` | Single-purpose TeX tool registry and router |
| `semantic/` | Semantic math unit parser and structural diff |
| `core/router.py` | Routes natural language, completion, OCR, and shorthand requests |
| `core/backend.py` | Readiness checks for llama-server, Ollama and OpenAI-compatible endpoints |
| `core/llama_server.py` | Built-in llama-server lifecycle, local port selection, model integrity and status |
| `core/download.py` | Streaming GGUF model downloads with progress, HF mirror, and SHA-256 verification |
| `core/model.py` | OpenAI-compatible chat wrapper for text and vision models |
| `core/validator.py`, `core/fixer.py`, `core/repair.py` | Validation and deterministic repair |
| `render/engine.py` | KaTeX and LaTeX highlighting |
| `store/` | Result history, request-level run logs, and custom preset persistence |

## Run Ledger And Data Portability

Every executable API path receives a unique `run_id`. Successful outputs use
the same ID in conversion history; failures remain visible in the run ledger
with status code and error details. Agent runs additionally persist the
planner trace, tool names, tool-call count, stop reason, latency, and tokens.
OCR records metadata only and never stores uploaded image bytes.

The list endpoint returns paginated summaries and omits the potentially large
trace payload. The UI fetches full detail only when a row is expanded, and
shows request success separately from formula validity. Run-log retention is
unlimited by default; positive day/item caps opt into cleanup.

The design adapts CC Switch's request-ledger principles—success/error symmetry,
indexed filters, request detail, and portable backups—to an on-device math
agent. It does not copy provider billing fields that TeXada does not need.
`history.db`, `runs.db`, and `shorthands.json` remain separate stores so users
can export/import results, diagnostics, and presets independently. Full backup
schema v2 contains all three plus non-sensitive settings.

Clipboard, paste and notifications are handled in the Tauri shell for desktop builds. The old Python platform adapter layer was removed because it was no longer used by the API or installer builds.

## Models

| Role | Default | Notes |
|------|---------|-------|
| Built-in text and vision | `MiniCPM-V-4.7-1B` | One llama-server checkpoint plus a vision projector |
| Ollama planner | `hf.co/openbmb/MiniCPM5-2B-GGUF:Q4_K_M` | Planning, tool selection and fallback completion |
| Ollama vision | `openbmb/minicpm-v4.6:latest` | OCR for handwritten or screenshot formulas |
| Compatibility | User-provided OpenAI-compatible endpoint | Migration path; MiniCPM5 is the runtime contract |

For the built-in backend, the startup, status and inference paths check for
the exact model ID in `/v1/models` and a healthy response from `/health`.
Polling does not generate tokens. When another model occupies the default
`http://127.0.0.1:8080` address, **Start** selects a temporary loopback port.
The status endpoint reports the active address while Settings retains the
configured address. Custom addresses require an explicit change on conflict.
**Stop** only terminates processes started by TeXada.

For the Ollama backend, text requests whose model name contains `minicpm5-2b`
disable thinking with `reasoning_effort: "none"`, sent through the SDK's
`extra_body`. This applies to planning, generation, completion, and retries;
it does not change OCR or other models' reasoning settings. The response budget
remains 2048 tokens for planning and at most 768 for formula generation and
completion. Thinking can still consume the visible-answer budget on other
reasoning-enabled models; generation/completion retain their existing fallback
for answers in the `reasoning` field.

The planner accepts normalized OpenAI `tool_calls` and raw MiniCPM5 XML. The
2026-09-12 comparison covers local Ollama; it does not certify other serving
runtimes or prove arbitrary mathematical correctness. Text and OCR retain
separate model names on the same configured endpoint.

## Frontend

The active UI lives in `tauri-shell/src/` and has no build step.

- Tabs: NL, OCR, completion, snippets, history, settings.
- Settings persist UI language, UI zoom, local Ollama host, local model names and cloud model credentials.
- History has separate Result and Run Log views. Results can be reused or copied; logs use paginated summaries, can be filtered by operation/status, and lazily load request detail and Agent trace when expanded.
- Settings can export/import full backups or independently manage result history, run logs, and custom presets.
- Formula blocks type into the current system cursor in desktop mode; copy buttons still copy.
- Header and neutral panel surfaces call the Tauri native `start_dragging` command; form controls, tabs, formula blocks and other interactive targets are excluded so IME composition and clicks remain stable.
- Browser development falls back to clipboard copy for insert-at-cursor behavior.

## Desktop Shell

The release desktop shell is Tauri only:

| Path | Role |
|------|------|
| `tauri-shell/src-tauri/` | Rust shell, tray icon, global shortcut, native clipboard, window drag and bundle config |
| `tauri-shell/src/` | Static frontend bundled into the Tauri app |
| `scripts/build-windows-app.ps1` | Windows local NSIS build helper |
| `scripts/build-backend-sidecar.py` | Builds the real PyInstaller backend sidecar for release or a stub for `cargo check` |
| `scripts/generate-app-icons.py` | Rebuilds the source PNG, macOS ICNS, Windows ICO and Tauri PNG icons |
| `.github/workflows/release-desktop.yml` | macOS arm64 DMG, macOS Intel DMG and Windows x64 NSIS release build |

The old Swift WKWebView shell and v1 prototype archive were removed because they were not part of the release build and duplicated current code paths.

## Configuration

Persistent config lives at `~/.texada/config.json`. Environment variables override config values.

Important variables:

| Variable | Purpose |
|----------|---------|
| `TEXADA_BACKEND` | `llama_server` (default), `ollama`, or `openai_compatible` |
| `TEXADA_LLAMA_SERVER_HOST` | llama-server address, default `http://127.0.0.1:8080` |
| `TEXADA_LLAMA_SERVER_BINARY` | llama-server binary path (packaged apps set this from the shell) |
| `TEXADA_LLAMA_MODELS_DIR` | Model directory, default `~/.texada/models` |
| `TEXADA_OLLAMA_HOST` | Local Ollama base URL, any host/port |
| `TEXADA_MODEL_NAME`, `TEXADA_VISION_MODEL_NAME` | Local text and vision model names |
| `TEXADA_OPENAI_BASE_URL` | Full OpenAI-compatible cloud base URL |
| `TEXADA_OPENAI_MODEL_NAME`, `TEXADA_OPENAI_VISION_MODEL_NAME` | Cloud text and vision model names |
| `TEXADA_OPENAI_API_KEY` | Cloud provider API key |
| `TEXADA_API_HOST`, `TEXADA_API_PORT` | FastAPI bind address |
| `TEXADA_API_BASE` | Explicit desktop shell API base |
| `TEXADA_DISABLE_BUNDLED_BACKEND` | Disable automatic sidecar startup for custom backend management |
| `TEXADA_API_TIMEOUT_SECS` | Tauri API request timeout |
| `TEXADA_INFERENCE_TIMEOUT_SECONDS`, `TEXADA_API_REQUEST_TIMEOUT_SECONDS` | Backend model and API request timeouts |

## CI And Release

- `Audit`: Ruff, pytest (including pinned `cas-eval` capability tests),
  pip-audit, npm audit, JS syntax check and Tauri `cargo check` on macOS and
  Windows. The Rust check creates a generated backend stub only to satisfy
  Tauri `externalBin` resolution.
- `Desktop Release`: runs pre-release audit, builds the real PyInstaller FastAPI sidecar, builds signed and notarized macOS DMGs plus the Windows NSIS EXE, and publishes the official release assets.
- The release sidecar installs only the `dev` extra. Because no runtime module
  imports `texada.cas`, optional SymPy/psutil/ANTLR/Lark/PyYAML dependencies are
  not bundled into desktop installers.
- macOS signing and notarization are controlled by repository secrets only. The workflow expects `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_TEAM_ID`, `APPLE_NOTARY_KEY_ID`, `APPLE_NOTARY_ISSUER_ID`, and `APPLE_NOTARY_KEY`; personal certificate contents are not documented in the repo.
- Source-run shell launchers and macOS LaunchAgent templates are intentionally not kept; packaged desktop releases are the supported user path.

## Current Cleanup Policy

Tracked source should describe one current app. Generated caches, local dependencies, archives, stale prototypes and compiled binaries are not kept in git.
