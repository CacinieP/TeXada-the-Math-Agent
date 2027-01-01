"""Pinned-parser and revision boundaries of the read-only target index."""

from dataclasses import FrozenInstanceError, replace

import pytest
from semantic_edit_lib import BINDINGS, CASES, load_edit_cases

from texada.semantic.anchors import (
    AnchorIndex,
    FormulaSnapshot,
    enumerate_edit_targets,
    resolve_anchor,
)
from texada.semantic.katex import shared_katex_parser
from texada.semantic.spans import SourceSpan, aligned_roots
from texada.semantic.structure import UnsupportedStructure

SNAPSHOT = FormulaSnapshot.create("a", 1, r"\frac{x+1}{y}")


@pytest.mark.parametrize(
    "case", load_edit_cases(CASES) + load_edit_cases(BINDINGS), ids=lambda row: row["case_id"]
)
def test_frozen_intervals_and_reasons(case):
    snapshot = FormulaSnapshot.create("a", 1, case["source_latex"])
    index = enumerate_edit_targets(snapshot)
    result = index.select(**case["target"])
    expected = case["expected"]
    if case["group"] == "boundary":
        assert result.anchor is None
        assert result.stop_reason == expected["reason"]
        if expected["status"] == "unsupported":
            assert index.stop_reason == expected["reason"] and not index.anchors
        else:
            assert index.stop_reason is None and index.anchors
        return
    assert result.stop_reason is None and result.anchor is not None
    target = result.anchor
    start, end = expected["span"]
    assert target.editable_span == SourceSpan(start, end)
    assert target.argument_span == SourceSpan(start - 1, end + 1)
    assert target.expected_source == snapshot.latex[start:end]
    assert resolve_anchor(snapshot, target).anchor == target


@pytest.mark.parametrize(
    "occurrence,role",
    [(True, "numerator"), (1.0, "numerator"), (0, "numerator"), (1, "other")],
)
def test_selection_rejects_invalid_addresses(occurrence, role):
    result = enumerate_edit_targets(SNAPSHOT).select(occurrence=occurrence, role=role)
    assert result.anchor is None and result.stop_reason == "target_resolution_failed"


def test_selection_requires_uniqueness_and_propagates_index_errors():
    anchor = enumerate_edit_targets(SNAPSHOT).anchors[0]
    duplicate = AnchorIndex((anchor, anchor))
    failed = AnchorIndex((anchor,), stop_reason="unreliable_parser")
    for index, reason in [(duplicate, "target_resolution_failed"), (failed, "unreliable_parser")]:
        result = index.select(occurrence=1, role="numerator")
        assert result.anchor is None and result.stop_reason == reason


def test_parenthesized_context_keeps_canonical_indexes_and_hides_its_fractions():
    source = r"(a-(b+\frac{c}{d}))+\frac{x}{y}+(a-b)"
    numer, denom = enumerate_edit_targets(FormulaSnapshot.create("a", 1, source)).anchors
    assert numer.role_path == "root[2].numerator"
    assert numer.occurrence == denom.occurrence == 1
    assert (numer.expected_source, denom.expected_source) == ("x", "y")
    with pytest.raises(UnsupportedStructure, match="ambiguous_structure_mapping"):
        aligned_roots(source)


def test_repeated_fragments_have_distinct_addresses_and_same_tree_hash():
    source = r"\frac{x}{x}+\frac{x}{x}"
    snapshot = FormulaSnapshot.create("a", 1, source)
    anchors = enumerate_edit_targets(snapshot).anchors
    assert len({a.anchor_id for a in anchors}) == 4
    assert len({a.subtree_hash for a in anchors}) == 1
    assert anchors[2].role_path == "root[2].numerator"
    assert anchors[2].editable_span == SourceSpan(18, 19)
    assert anchors == enumerate_edit_targets(snapshot).anchors
    with pytest.raises(FrozenInstanceError):
        anchors[2].role = "denominator"


def test_offsets_preserve_argument_whitespace_and_nested_source():
    source = r"𝒙+\frac  { {𝒚} }  {\sqrt{\frac{x}{y}}}"
    numer, denom = enumerate_edit_targets(FormulaSnapshot.create("a", 1, source)).anchors
    assert numer.argument_span == SourceSpan(9, 16)
    assert numer.expected_source == " {𝒚} "
    assert denom.expected_source == r"\sqrt{\frac{x}{y}}"


@pytest.mark.parametrize(
    "source,reason",
    [
        (r"\frac{x}{y}^2", "unsupported_argument_form"),
        (r"\genfrac{}{}{}{}{x}{y}", "unsupported_argument_form"),
        (r"\sqrt{\frac{x}{y}}", "unsupported_argument_form"),
        (r"\frac{x}{y}+\binom{x}{y}", "unsupported_target"),
        (r"\frac{x}{y}+{a+b}", "ambiguous_structure_mapping"),
        (r"(a-b]+\frac{x}{y}", "ambiguous_structure_mapping"),
        (r"(a-b)^2+\frac{x}{y}", "ambiguous_structure_mapping"),
        (r"(a-b)+\,\frac{x}{y}", "ambiguous_structure_mapping"),
        (r"(a-b)+{x+y}+\frac{x}{y}", "ambiguous_structure_mapping"),
        (r"\frac{x}{y}+\unknown", "unreliable_parser"),
        ("{" * 101 + r"\frac{x}{y}" + "}" * 101, "unreliable_parser"),
    ],
)
def test_unsupported_input_never_returns_partial_targets(source, reason):
    index = enumerate_edit_targets(FormulaSnapshot.create("a", 1, source))
    assert index.stop_reason == reason
    assert not index.anchors


@pytest.mark.parametrize(
    "field,value,reason",
    [
        ("state_id", "b", "source_state_mismatch"),
        ("revision", 2, "stale_revision"),
        ("source_hash", "changed", "source_hash_mismatch"),
        ("latex", SNAPSHOT.latex + " ", "source_hash_mismatch"),
    ],
)
def test_snapshot_binding(field, value, reason):
    anchor = enumerate_edit_targets(SNAPSHOT).anchors[0]
    result = resolve_anchor(replace(SNAPSHOT, **{field: value}), anchor)
    assert result.anchor is None and result.stop_reason == reason


@pytest.mark.parametrize(
    "field,value",
    [
        ("role_path", "root[1].numerator"),
        ("role", "denominator"),
        ("occurrence", 2),
        ("expected_source", "x"),
        ("anchor_id", "other"),
        ("argument_span", SourceSpan(5, 9)),
        ("editable_span", SourceSpan(6, 8)),
        ("subtree_hash", "different"),
    ],
)
def test_anchor_identification_is_not_just_its_digest(field, value):
    anchor = enumerate_edit_targets(SNAPSHOT).anchors[0]
    forged = replace(anchor, **{field: value})
    assert resolve_anchor(SNAPSHOT, forged).stop_reason == "anchor_mismatch"


@pytest.mark.parametrize("fault", ["missing", "bounds", "reversed", "borrowed", "fallback"])
def test_bad_raw_locations_or_fallback_never_guess(monkeypatch, fault):
    parser = shared_katex_parser()
    result = parser.parse(SNAPSHOT.latex)
    node = result.ast[0]
    if fault == "fallback":
        result.version = "unknown"
    elif fault == "missing":
        del node["denom"]["loc"]
    elif fault == "bounds":
        node["numer"]["loc"]["end"] = 500
    elif fault == "reversed":
        node["numer"]["loc"]["start"] = 11
    else:
        node["numer"]["loc"] = node["denom"]["loc"]
    monkeypatch.setattr(parser, "parse", lambda _: result)
    index = enumerate_edit_targets(SNAPSHOT)
    assert not index.anchors
    assert index.stop_reason == ("unreliable_parser" if fault == "fallback" else "span_unavailable")
