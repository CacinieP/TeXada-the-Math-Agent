"""End-to-end, in-process edit checks, including the actual six-tool router."""

from dataclasses import replace
from unittest.mock import AsyncMock

import pytest
from edit_support import SOURCE, request_edit

from texada.agent.mutation_scope import MutationScopeGuard
from texada.agent.runtime import TeXadaAgentRuntime
from texada.config import TeXadaConfig
from texada.runtime import CommitBarrierError, FormulaState, execute_edit
from texada.runtime.edit import REQUIRED_EVIDENCE
from texada.tools import TeXToolset, ToolRouter


async def test_real_tools_commit_only_one_authorized_role_and_replay(tmp_path):
    state = FormulaState(SOURCE)
    grant, proposal = request_edit(state)
    tools = ToolRouter(TeXToolset(TeXadaConfig(data_dir=tmp_path)))
    assert len(tools.names) == 6
    tools.execute = AsyncMock(wraps=tools.execute)
    result = await execute_edit(state, grant=grant, proposal=proposal, tools=tools)
    assert result.status == "applied" and result.committed and state.committed
    assert state.latex == result.latex == r"\frac{x}{y} + \frac{x+2}{y}"
    assert state.revision == 2
    assert [call.args[0] for call in tools.execute.await_args_list] == [
        "compile_tex",
        "render_math",
    ]
    assert result.checks == REQUIRED_EVIDENCE
    evidence = state.ledger.evidence
    assert all(item.output["binding"] == evidence[0].output["binding"] for item in evidence)
    assert evidence[0].output["binding"]["candidate_hash"] == state.snapshot().source_hash
    assert state.commit(expected_revision=2).evidence == tuple(item.sequence for item in evidence)
    assert not evidence[5].output["semantics_preserving_declared"]
    old = state.to_dict()
    assert await execute_edit(state, grant=grant, proposal=proposal, tools=tools) == result
    conflict = proposal.model_copy(update={"replacement_latex": "x-2"})
    failed = await execute_edit(state, grant=grant, proposal=conflict, tools=tools)
    assert failed.stop_reason == "edit_id_conflict" and not failed.committed
    assert state.to_dict() == old and tools.execute.await_count == 2


@pytest.mark.parametrize(
    ("prefix", "source", "forbidden"),
    [
        (r"\frac{x}{", r"\frac{x}{y}", "u"),
        (r"\frac{1", r"\frac{1}{y}", "12"),
        (r"\frac{1", r"\frac{1}{y}", "1.2"),
        (r"\frac{\sin", r"\frac{\sin x}{y}", r"\sinh x"),
    ],
)
async def test_completion_preserves_original_prefix_and_allows_suffix_edits(
    tmp_path, prefix, source, forbidden
):
    runtime = TeXadaAgentRuntime(TeXadaConfig(data_dir=tmp_path))
    parent = await runtime.run_candidate("completion", prefix, source, initial_tokens_used=0)
    assert parent.committed and parent.stop_reason == "deterministic_candidate"
    state = parent._formula_state
    before = state.to_dict()
    runtime.tools.execute = AsyncMock(wraps=runtime.tools.execute)
    grant, proposal = request_edit(state, index=0, replacement=forbidden)
    denied = await execute_edit(state, grant=grant, proposal=proposal, tools=runtime.tools)
    assert denied.stop_reason == "out_of_scope" and not denied.committed
    assert state.to_dict() == before
    runtime.tools.execute.assert_not_awaited()

    grant, proposal = request_edit(state, index=1, replacement="x<y")
    allowed = await execute_edit(state, grant=grant, proposal=proposal, tools=runtime.tools)
    assert allowed.committed and allowed.latex == source.removesuffix("{y}") + "{x<y}"
    assert len(state.ledger.commits) == 2


async def test_exact_noop_still_requires_a_runtime_grant():
    state = FormulaState(SOURCE)
    grant, proposal = request_edit(state, replacement="x")
    tools = AsyncMock()
    for bad in (None, MutationScopeGuard(task="ocr").grant("planner"), replace(grant)):
        failure = await execute_edit(state, grant=bad, proposal=proposal, tools=tools)
        assert failure.stop_reason == "target_not_authorized"
    result = await execute_edit(state, grant=grant, proposal=proposal, tools=tools)
    assert result.status == "unchanged" and not result.committed
    assert state.revision == 1 and state.ledger.evidence == state.ledger.commits == ()
    tools.execute.assert_not_awaited()


async def test_state_and_role_are_both_authoritative():
    state, other = FormulaState(SOURCE), FormulaState(SOURCE)
    grant, proposal = request_edit(state, edit_id="a")
    with pytest.raises(CommitBarrierError, match="edit_id_conflict"):
        request_edit(state, index=1, edit_id="a")
    other_grant, other_proposal = request_edit(other)
    for g, p in ((other_grant, other_proposal), (grant, other_proposal)):
        result = await execute_edit(state, grant=g, proposal=p, tools=AsyncMock())
        assert result.stop_reason == "target_not_authorized"
    assert state.latex == other.latex == SOURCE


@pytest.mark.parametrize(
    "kind",
    [
        "matrix_constraints",
        "transcription_constraints",
        "mutation_scope",
        "matrix_spec",
        "review_required",
    ],
)
async def test_historical_constraints_and_scope_violations_cannot_disappear(kind):
    state = FormulaState(SOURCE)
    if kind in ("matrix_spec", "review_required"):
        setattr(state, kind, True)
    else:
        state.add_evidence(revision=1, kind=kind, ok=kind != "mutation_scope")
    state.revise(SOURCE + "+1", expected_revision=1, origin="planner")
    grant, proposal = request_edit(state)
    old = state.to_dict()
    result = await execute_edit(state, grant=grant, proposal=proposal, tools=AsyncMock())
    assert result.stop_reason == {
        "mutation_scope": "prior_scope_violation",
        "review_required": "review_required",
    }.get(kind, "inherited_constraints_unsupported")
    assert state.to_dict() == old


async def test_replay_revalidates_even_an_equal_but_malformed_pydantic_copy():
    state = FormulaState(SOURCE)
    grant, proposal = request_edit(state, replacement="x")
    tools = AsyncMock()
    success = await execute_edit(state, grant=grant, proposal=proposal, tools=tools)
    assert success.status == "unchanged"
    invalid = proposal.model_copy(update={"expected_revision": True})
    failure = await execute_edit(state, grant=grant, proposal=invalid, tools=tools)
    assert failure.stop_reason == "invalid_patch_schema"


async def test_replay_results_cover_the_manifest_and_recompute(tmp_path):
    import json

    from run_semantic_edit import replay, timing_summary
    from semantic_edit_lib import (
        BINDINGS,
        CASES,
        load_edit_cases,
        summarize_edit_results,
    )

    summary = await replay(CASES, BINDINGS, tmp_path)
    rows = [json.loads(line) for line in (tmp_path / "results.jsonl").read_text().splitlines()]
    manifest = load_edit_cases(CASES) + load_edit_cases(BINDINGS)
    assert [row["case_id"] for row in rows] == [case["case_id"] for case in manifest]
    assert summary["passed"] == summary["total"] == 80
    assert summary["pairs"]["passed"] == 8
    assert {k: v["committed"] for k, v in summary["bindings"].items()} == {
        "correct": 8, "neighbor": 0, "stale": 0, "other_candidate": 0,
    }
    assert summary["model_calls"] == 0
    assert summary["stage"] == "runtime"
    assert summary["injection_paths"] == {"splice": 15, "pre_splice": 1}
    for row, case in zip(rows, manifest, strict=True):
        if row["group"] == "binding":
            assert row["actual"]["parent_revision"] == case["parent_revision"]
            assert row["actual"]["candidate_latex"] == case["reference_latex"]
        if row["case_id"] in {"boundary-04", "boundary-05"}:
            assert row["actual"]["checks"] == []
            assert row["reason"] == "target_resolution_failed"
    assert summary["timings_ms"] == timing_summary(rows)
    assert summary == json.loads((tmp_path / "summary.json").read_text())
    for key, value in summarize_edit_results(rows).items():
        assert summary[key] == value


async def test_actual_render_fallback_is_not_publication_evidence(tmp_path, monkeypatch):
    from texada.semantic.katex import KaTeXRenderResult, shared_katex_parser

    state = FormulaState(SOURCE)
    grant, proposal = request_edit(state)
    tools = ToolRouter(TeXToolset(TeXadaConfig(data_dir=tmp_path)))
    monkeypatch.setattr(shared_katex_parser(), "render", lambda _: KaTeXRenderResult(ok=False))
    result = await execute_edit(state, grant=grant, proposal=proposal, tools=tools)
    assert result.stop_reason == "render_degraded"
    assert state.to_dict() == FormulaState(SOURCE).to_dict()
