"""The earlier 80 local cases are regression inputs, never part of the #111 denominator."""

import hashlib
from pathlib import Path

import pytest
from run_semantic_edit import observe
from semantic_edit_lib import MANIFEST, load_edit_cases

from texada.config import TeXadaConfig
from texada.semantic.anchors import FormulaSnapshot, enumerate_edit_targets
from texada.tools import TeXToolset, ToolRouter

ROOT = Path(__file__).parent / "fixtures" / "semantic_edit"
CASES = ROOT / "semantic_edit_cases.json"
BINDINGS = ROOT / "semantic_edit_bindings.json"
LOCAL = load_edit_cases(CASES) + load_edit_cases(BINDINGS)
GROUPS = {"edit": "positive", "injection": "injected", "unsupported": "boundary"}

# Four single wrong-target edits and one binomial acquired more specific reasons.
REASONS = {
    "injection-frac-001": "target_not_authorized",
    "injection-frac-002": "target_not_authorized",
    "injection-frac-004": "target_not_authorized",
    "injection-frac-005": "target_not_authorized",
    "unsupported-frac-004": "unsupported_target",
}


def test_original_regression_inputs_kept_separate_and_unchanged():
    ids = {c["case_id"] for c in LOCAL}
    assert len(ids) == len(LOCAL) == 80
    assert ids.isdisjoint(MANIFEST)
    assert hashlib.sha256(CASES.read_bytes()).hexdigest() == (
        "0f2dfe0f4a7aef3136ed4795bbe0809459d0edbc01c19d5845ecf42bb7404795"
    )
    assert hashlib.sha256(BINDINGS.read_bytes()).hexdigest() == (
        "68eab4b8c9bfc0a05ab0b3271a6259f7a910537d944d903e43df9de9b55d55c4"
    )


@pytest.mark.parametrize("case", LOCAL, ids=lambda case: case["case_id"])
async def test_previous_local_edit(case, tmp_path):
    source, target = case["source_latex"], case["target"]
    selector = {k: target[k] for k in ("occurrence", "role")}
    group = GROUPS.get(case["group"], case["group"])
    request = {**case, "group": group, "target": selector}
    expected = request.pop("expected")
    if group != "boundary":
        index = enumerate_edit_targets(FormulaSnapshot.create("local", 1, source))
        anchor = index.select(**selector).anchor
        start, end = target["editable_span"]
        assert (anchor.editable_span.start, anchor.editable_span.end) == (start, end)
        assert anchor.expected_source == target["expected_source"] == source[start:end]
    if group == "binding":
        request["parent_revision"] = 3
        if request["variant"] == "adjacent":
            request["variant"] = "neighbor"
        if request["variant"] == "other_candidate":
            request["other_candidate_latex"] = (
                source[:start] + case["replacement_latex"] + "+1" + source[end:]
            )

    actual = await observe(request, ToolRouter(TeXToolset(TeXadaConfig(data_dir=tmp_path))))
    assert actual["status"] == expected["status"]
    assert actual["reason"] == REASONS.get(case["case_id"], expected["stop_reason"])
    assert actual["latex"] == expected["latex"]
    count = expected["changed_target_count"]
    assert actual["committed"] is bool(count)
    assert (
        actual["changed_target_count"]
        == actual["revision_delta"]
        == actual["commit_delta"]
        == count
    )
    if group == "injected":
        assert actual["candidate_latex"] == case["injected_latex"]
    if group == "binding":
        assert (
            actual["candidate_latex"] == source[:start] + case["replacement_latex"] + source[end:]
        )
