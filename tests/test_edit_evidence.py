"""Individually break every evidence kind at the actual publication boundary."""

from dataclasses import replace

import pytest
from edit_support import SOURCE, LocalTools, request_edit

from texada.runtime import CommitBarrierError, FormulaState, execute_edit
from texada.runtime.edit import REQUIRED_EVIDENCE
from texada.semantic.katex import shared_katex_parser
from texada.store.pending_review import (
    PendingReviewStore,
    ReviewBinding,
    ReviewError,
    input_source_hash,
)
from texada.types import RenderResult


@pytest.mark.parametrize("kind", REQUIRED_EVIDENCE)
@pytest.mark.parametrize(
    "fault",
    [
        "missing",
        "failed",
        "degraded",
        "target_id",
        "candidate_hash",
        "state_id",
        "source_hash",
        "parent_revision",
        "payload_hash",
        "edit_id",
    ],
)
async def test_each_proof_is_required_and_bound(monkeypatch, kind, fault):
    state = FormulaState(SOURCE)
    other = FormulaState(SOURCE)
    grant, proposal = request_edit(state)
    before = state.to_dict()
    publish = state.publish_verified_edit

    def corrupt(*, evidence, **kwargs):
        items = list(evidence)
        index = REQUIRED_EVIDENCE.index(kind)
        item = items[index]
        if fault == "missing":
            del items[index]
        elif fault == "failed":
            items[index] = replace(item, ok=False)
        elif fault == "degraded":
            items[index] = replace(item, output={**item.output, "degraded": True})
        else:
            changed = {"state_id": other.state_id, "parent_revision": 0}.get(fault, "other")
            items[index] = replace(item, binding=replace(item.binding, **{fault: changed}))
        return publish(evidence=tuple(items), **kwargs)

    monkeypatch.setattr(state, "publish_verified_edit", corrupt)
    result = await execute_edit(state, grant=grant, proposal=proposal, tools=LocalTools())
    assert result.status == "rejected" and not result.committed
    assert result.stop_reason == {
        "missing": "missing_edit_evidence",
        "failed": "failed_edit_evidence",
        "degraded": "failed_edit_evidence",
    }.get(fault, "evidence_binding_mismatch")
    assert state.to_dict() == before


@pytest.mark.parametrize(
    "fault",
    ["echo", "missing_mode", "wrong_mode", "missing_html", "empty", "invalid", "fallback", "other"],
)
async def test_render_requires_katex_output_for_this_formula(fault):
    class FaultyRenderer(LocalTools):
        async def execute(self, name, arguments):
            obs = await super().execute(name, arguments)
            if name == "render_math":
                if fault == "echo":
                    obs.output = {"latex": arguments["latex"]}
                elif fault == "missing_mode":
                    del obs.output["mode"]
                elif fault == "wrong_mode":
                    obs.output["mode"] = "latex"
                elif fault == "missing_html":
                    del obs.output["katex_html"]
                elif fault == "empty":
                    obs.output["katex_html"] = " \n "
                elif fault == "invalid":
                    obs.output["katex_html"] = "<span>placeholder</span>"
                elif fault == "fallback":
                    obs.output["katex_html"] += "<span data-render-fallback='true'>x</span>"
                elif fault == "other":
                    obs.output["katex_html"] = shared_katex_parser().render(SOURCE).html
            return obs

    state = FormulaState(SOURCE)
    grant, proposal = request_edit(state)
    before = state.to_dict()
    result = await execute_edit(state, grant=grant, proposal=proposal, tools=FaultyRenderer())
    assert result.stop_reason == "render_degraded" and not result.committed
    assert state.to_dict() == before


async def test_publication_rejects_stripped_render_artifact(monkeypatch):
    state = FormulaState(SOURCE)
    grant, proposal = request_edit(state)
    before = state.to_dict()
    publish = state.publish_verified_edit

    def strip_html(*, evidence, **kwargs):
        render = next(item for item in evidence if item.kind == "render_math")
        del render.output["katex_html"]
        return publish(evidence=evidence, **kwargs)

    monkeypatch.setattr(state, "publish_verified_edit", strip_html)
    result = await execute_edit(state, grant=grant, proposal=proposal, tools=LocalTools())
    assert result.stop_reason == "render_degraded" and state.to_dict() == before


async def test_cannot_resubmit_captured_checks_outside_the_verified_attempt(monkeypatch):
    state = FormulaState(SOURCE)
    grant, proposal = request_edit(state)
    captured = {}
    publish = state.publish_verified_edit

    def interrupt(**kwargs):
        captured.update(kwargs)
        raise CommitBarrierError("abandoned")

    monkeypatch.setattr(state, "publish_verified_edit", interrupt)
    result = await execute_edit(state, grant=grant, proposal=proposal, tools=LocalTools())
    assert result.stop_reason == "abandoned"
    with pytest.raises(CommitBarrierError, match="target_not_authorized"):
        publish(**captured)
    assert not state.committed and state.revision == 1


def test_human_review_cannot_override_hard_edit_checks():
    state = FormulaState(SOURCE)
    state.revise(r"\frac{a}{b}", origin="semantic_edit", expected_revision=1)
    state.add_evidence(revision=2, kind="compile_tex", ok=True, output={"valid": True})
    state.add_evidence(revision=2, kind="render_math", ok=True)
    store = PendingReviewStore()
    dto = store.register(
        state,
        input_hash=input_source_hash(SOURCE),
        source_text=SOURCE,
        render=RenderResult(state.latex),
        reasons=["review"],
    )
    binding = ReviewBinding(**dto["binding"])
    before = state.to_dict()
    with pytest.raises(ReviewError, match="verified publication"):
        store.decide(dto["id"], decision="accept", binding=binding)
    assert state.to_dict() == before and not state.committed


@pytest.mark.parametrize("ordinary_followup", [False, True])
async def test_unverified_parent_cannot_be_carried_into_a_later_commit(ordinary_followup):
    state = FormulaState(SOURCE)
    state.revise(SOURCE + "+b", expected_revision=1, origin="semantic_edit")
    if ordinary_followup:
        state.revise(SOURCE + "+b+c", expected_revision=2, origin="planner")
    state.add_evidence(revision=state.revision, kind="compile_tex", ok=True, output={"valid": True})
    state.add_evidence(revision=state.revision, kind="render_math", ok=True)
    with pytest.raises(CommitBarrierError, match="verified publication"):
        state.commit(expected_revision=state.revision)
    before = state.to_dict()
    grant, proposal = request_edit(state)
    failure = await execute_edit(state, grant=grant, proposal=proposal, tools=LocalTools())
    assert failure.stop_reason == "unverified_parent_edit" and state.to_dict() == before


async def test_verified_edit_is_a_valid_parent_for_the_next_independent_edit():
    state = FormulaState(SOURCE)
    for index in (2, 1):
        grant, proposal = request_edit(state, replacement="z", index=index)
        result = await execute_edit(state, grant=grant, proposal=proposal, tools=LocalTools())
        assert result.committed
    assert state.latex == r"\frac{x}{z} + \frac{z}{y}"
    assert state.revision == 3 and len(state.ledger.commits) == 2
    assert len(state.ledger.evidence) == 16


@pytest.mark.parametrize("forged_metadata", [False, True])
async def test_candidate_cannot_borrow_verification_from_another_payload(
    monkeypatch, forged_metadata
):
    from texada.runtime import edit

    state = FormulaState(SOURCE)
    grant, proposal = request_edit(state)
    apply = edit.apply_patch

    def swap(snapshot, anchor, grant, proposal):
        expected = apply(snapshot, anchor, grant, proposal)
        other = apply(
            snapshot, anchor, grant, proposal.model_copy(update={"replacement_latex": "y"})
        )
        candidate = other.candidate
        if forged_metadata:
            candidate = replace(candidate, after_fragment=proposal.replacement_latex)
        return replace(expected, candidate=candidate)

    monkeypatch.setattr(edit, "apply_patch", swap)
    result = await execute_edit(state, grant=grant, proposal=proposal, tools=LocalTools())
    assert result.stop_reason == (
        "payload_mismatch" if forged_metadata else "evidence_binding_mismatch"
    )
    assert state.to_dict() == FormulaState(SOURCE).to_dict()
