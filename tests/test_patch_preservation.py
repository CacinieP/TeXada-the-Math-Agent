"""Negative controls for local patch validation independent of the applier."""

from dataclasses import replace

import pytest
from pydantic import ValidationError
from semantic_edit_lib import CASES, load_edit_cases

from texada.semantic.anchors import FormulaSnapshot, enumerate_edit_targets, source_digest
from texada.semantic.parser import SemanticParser
from texada.semantic.patch import (
    EditGrant,
    PatchProposal,
    apply_patch,
    verify_patch_candidate,
)


def setup_patch(source=r"\frac{x}{y}", replacement="z", index=0):
    snapshot = FormulaSnapshot.create("doc", 1, source)
    anchor = enumerate_edit_targets(snapshot).anchors[index]
    grant = EditGrant("edit", "doc", 1, snapshot.source_hash, anchor.anchor_id, "replace_subtree")
    proposal = PatchProposal(
        expected_revision=1,
        target_id=anchor.anchor_id,
        operation=grant.allowed_operation,
        replacement_latex=replacement,
    )
    return snapshot, anchor, grant, proposal


@pytest.mark.parametrize(
    "case",
    [case for case in load_edit_cases(CASES) if case["group"] == "injected"],
    ids=lambda c: c["case_id"],
)
def test_verifier_checks_authored_injections_even_without_splicing(case):
    target = case["target"]
    index = 2 * (target["occurrence"] - 1) + (target["role"] == "denominator")
    snap, anchor, _, proposal = setup_patch(case["source_latex"], case["replacement_latex"], index)
    result = verify_patch_candidate(snap, anchor, proposal, case["injected_latex"])
    assert not result.ok
    assert result.stop_reason == case["expected"]["reason"]


@pytest.mark.parametrize(
    "candidate,reason",
    [
        (r"\frac{x}{z} + a", "target_not_authorized"),
        (r"\frac{x}{b} + a", "outside_structure_changed"),
        (r"\frac{x}{z}+a", "outside_structure_changed"),
        (r"\frac{z}{z} + a", "outside_structure_changed"),
        (r"\frac{x}{y} + z", "outside_structure_changed"),
        (r"\frac{x}{ y} + a", "outside_source_changed"),
        (r"\frac{x}{y} + a", "payload_mismatch"),
    ],
)
def test_wrong_target_requires_exact_payload_and_no_other_change(monkeypatch, candidate, reason):
    monkeypatch.setattr("texada.semantic.patch._splice", lambda *_: candidate)
    result = apply_patch(*setup_patch(r"\frac{x}{y} + a"))
    assert result.status == "rejected" and result.stop_reason == reason
    assert result.candidate is None


def test_correct_edit_with_parentheses_before_and_after_the_target():
    result = apply_patch(*setup_patch(r"(a-(b+c))+\frac{x}{y}+a-(b-c)"))
    assert result.status == "verified"
    assert result.candidate.latex == r"(a-(b+c))+\frac{z}{y}+a-(b-c)"
    assert result.verification.role_path == "root[2].numerator"


@pytest.mark.parametrize(
    "candidate,structure,source,payload",
    [
        (r"\frac{z}{y} + a", True, True, True),
        (r"\frac{z}{y}+a", True, False, True),
        (r"\frac{x}{y} + a", True, True, False),
        (r"\frac{z}{b} + a", False, False, True),
        (r"\frac{z}{y}+\frac{z}{y} + a", False, False, True),
        (r"\binom{z}{y} + a", False, False, True),
        (r"\frac{z}{y} - a", False, False, True),
        (r"\frac{z }{y} + a", True, True, False),
    ],
)
def test_independent_checks_survive_multiple_failures(candidate, structure, source, payload):
    snap, anchor, _, proposal = setup_patch(r"\frac{x}{y} + a")
    result = verify_patch_candidate(snap, anchor, proposal, candidate)
    assert result.checks["structure_preservation"] is structure
    assert result.checks["source_preservation"] is source
    assert result.checks["edit_payload"] is payload
    assert result.ok == (structure and source and payload)


def test_exact_source_and_metadata_are_bound_to_candidate():
    before = r"  𝒙+\frac{x}{y}  \leq  \frac{x}{y} "
    after = r"  𝒙+\frac{x}{y}  \leq  \frac{ {x} }{y} "
    snapshot, anchor, grant, proposal = setup_patch(before, " {x} ", 2)
    result = apply_patch(snapshot, anchor, grant, proposal)
    assert result.status == "verified"
    assert result.candidate.latex == after
    assert result.candidate.candidate_hash == source_digest(after)
    assert result.candidate.before_fragment == "x"
    assert result.candidate.after_fragment == " {x} "
    assert result.verification.role_path == anchor.role_path
    assert result.verification.parser == "katex-0.18.2-raw-ast"
    assert all(result.verification.checks.values())
    assert snapshot.latex == before


@pytest.mark.parametrize(
    "update",
    [
        {"target_id": "other"},
        {"edit_id": ""},
        {"state_id": "elsewhere"},
        {"source_hash": "old"},
        {"parent_revision": 2},
        {"parent_revision": True},
        {"allowed_operation": "repair_tex"},
    ],
)
def test_grant_checked_before_exact_noop(update):
    snap, anchor, grant, proposal = setup_patch(replacement="x")
    assert apply_patch(snap, anchor, grant, proposal).status == "unchanged"
    result = apply_patch(snap, anchor, replace(grant, **update), proposal)
    assert result.stop_reason == "target_not_authorized" and result.candidate is None


@pytest.mark.parametrize(
    "update",
    [
        {"expected_revision": 0},
        {"expected_revision": "1"},
        {"expected_revision": True},
        {"target_id": ""},
        {"target_id": "a" * 129},
        {"operation": "overwrite"},
        {"replacement_latex": "  "},
        {"replacement_latex": "x" * 4001},
        {"candidate_latex": "x"},
        {"grant": True},
        {"editable_span": [0, 1]},
        {"verified": True},
    ],
)
def test_strict_input_cannot_supply_location_permissions_or_results(update):
    snap, anchor, grant, proposal = setup_patch()
    with pytest.raises(ValidationError):
        proposal.target_id = "other"
    invalid = {**proposal.model_dump(), **update}
    assert apply_patch(snap, anchor, grant, invalid).stop_reason == "invalid_patch_schema"
    assert verify_patch_candidate(snap, anchor, invalid, "x").stop_reason == "invalid_patch_schema"


@pytest.mark.parametrize(
    "bad",
    [
        r"x}{y}+\frac{z",
        r"\def\foo{x}\foo",
        r"\def1{x}y",
        r"\let1x y",
        r"\newcommand{\xx}{a}b",
        "{}",
        r"\,",
        "{" * 101 + "x" + "}" * 101,
        "x" * 4000,
    ],
)
def test_fragment_and_combined_formula_checked_before_assembly(monkeypatch, bad):
    def never_called(*_):
        pytest.fail("invalid replacement reached splice")

    monkeypatch.setattr("texada.semantic.patch._splice", never_called)
    result = apply_patch(*setup_patch(replacement=bad))
    assert result.stop_reason == "invalid_replacement"


def test_diff_is_explanatory_but_degraded_alignment_blocks_publication():
    result = apply_patch(*setup_patch(r"\frac{x}{y}" + "+x" * 60))
    assert result.stop_reason == "diff_degraded"
    assert not result.verification.checks["diff"]
    assert result.verification.checks["structure_preservation"]
    assert result.candidate is None


def test_tolerant_diff_parser_cannot_supply_evidence(monkeypatch):
    fallback = SemanticParser(use_katex=False)
    monkeypatch.setattr("texada.semantic.diff.SemanticParser", lambda: fallback)
    result = apply_patch(*setup_patch())
    assert result.stop_reason == "unreliable_parser"
    assert not result.verification.checks["diff"]
