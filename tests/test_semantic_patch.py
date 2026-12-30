"""A3 checks candidate generation and verification without a live ledger."""

import pytest
from semantic_edit_lib import (
    BINDINGS,
    CASES,
    evaluate_candidate,
    load_edit_cases,
    summarize_edit_results,
    validate_edit_cases,
)


def test_all_nonbinding_fixtures_and_injected_candidates():
    cases = load_edit_cases(CASES)
    validate_edit_cases(cases + load_edit_cases(BINDINGS))
    rows = [evaluate_candidate(case) for case in cases]
    summary = summarize_edit_results(rows)
    assert [row["case_id"] for row in rows] == [case["case_id"] for case in cases]
    assert summary["stage"] == "candidate"
    assert summary["total"] == 48
    assert summary["passed"] == 48, [row for row in rows if not row["passed"]]
    assert summary["pairs"]["passed"] == 8
    assert summary["statuses"] == {
        "verified": 16,
        "rejected": 18,
        "unchanged": 8,
        "unsupported": 6,
    }
    for row in rows:
        actual = row["actual"]
        assert "committed" not in actual
        if row["group"] == "positive":
            assert actual["parser"] == "katex-0.18.2-raw-ast"
            assert actual["role_path"].startswith("root[")
            assert all(actual["checks"].values())
        if row["group"] == "injected":
            assert actual["status"] == "rejected"


def test_binding_requires_runtime():
    with pytest.raises(ValueError, match="runtime"):
        evaluate_candidate(load_edit_cases(BINDINGS)[0])
