"""Offline A1 fixture and scorer contracts, independent of production edit code."""
from __future__ import annotations

import json
from copy import deepcopy

import pytest
from semantic_edit_lib import (
    BINDINGS,
    CASES,
    load_edit_cases,
    score_edit_case,
    summarize_edit_results,
    validate_edit_cases,
)

CASES_48 = load_edit_cases(CASES)
ALL = CASES_48 + load_edit_cases(BINDINGS)


def _recorded(case: dict) -> dict:
    # Prebuilt observations exercise the scorer only. Runners supply actual results.
    expected = case["expected"]
    delta = int(expected["status"] == "applied")
    return dict(status=expected["status"], latex=expected["latex"],
                stop_reason=expected["stop_reason"], committed=bool(delta),
                revision_delta=delta, commit_delta=delta)


def test_fixed_manifest_and_strict_references():
    assert len(CASES_48) == 48
    assert len(ALL) == len({case["case_id"] for case in ALL}) == 80
    validate_edit_cases(ALL)


@pytest.mark.parametrize("mutate", [
    lambda cases: cases.pop(),
    lambda cases: cases.__setitem__(2, cases[1]),
    lambda cases: cases[0].update(case_id="edit-frac-999"),
    lambda cases: cases[0].update(group="binding"),
    lambda cases: cases[0].update(pair_id=cases[2]["pair_id"]),
    lambda cases: cases[1].update(cases[0], case_id=cases[1]["case_id"]),
    lambda cases: cases[-1].update(variant="stale"),
    lambda cases: cases[-1].update(evidence_kind="compile_tex"),
    lambda cases: cases[-1].update(replacement_latex="p"),
    lambda cases: cases[0]["target"].update(editable_span=[5, 8]),
    lambda cases: cases[0]["target"].update(expected_source="z"),
    lambda cases: cases[0]["expected"].update(latex=r"\frac{x+1}{z}"),
    lambda cases: cases[0]["provenance"].pop("kind"),
    lambda cases: cases[16].update(injected_latex=r"\unknown!"),
    lambda cases: cases[40]["expected"].update(stop_reason=None),
])
def test_incomplete_or_inconsistent_manifest_fails(mutate):
    corrupted = deepcopy(ALL)
    mutate(corrupted)
    with pytest.raises(ValueError):
        validate_edit_cases(corrupted)


@pytest.mark.parametrize("version", [0, 2, True, "1"])
def test_version_required(tmp_path, version):
    path = tmp_path / "bad.json"
    path.write_text(json.dumps({"schema_version": version, "cases": []}))
    with pytest.raises(ValueError):
        load_edit_cases(path)


@pytest.mark.parametrize(("latex", "structure"), [
    (r"\frac{x+1}{y}+\frac{x+3}{y}", "MATCH"),
    (r"\frac{x+3}{y}+\frac{x+1}{y}", "DIFFERENT"),
    (r"\frac{x+1}{y} +\frac{x+3}{y}", "MATCH"),
    (r"\placeholder{}", "UNSUPPORTED"),
])
def test_structure_and_exact_text_are_independent(latex, structure):
    case = ALL[7]
    row = score_edit_case(case, {**_recorded(case), "latex": latex})
    assert row["strict_structure"]["status"] == structure
    assert row["passed"] == (latex == case["expected"]["latex"])


def test_missing_result_and_wrong_rejection_are_failures():
    missing = score_edit_case(ALL[0], None)
    assert not missing["passed"]
    assert missing["strict_structure"]["status"] == "NOT_CHECKED"
    summary = summarize_edit_results([missing])
    assert summary["groups"]["edit"]["pass_rate"] == 0
    assert summary["groups"]["injection"]["pass_rate"] == "N/A"
    assert summary["strict_structure"]["match_rate_comparable"] == "N/A"
    assert summarize_edit_results([])["pass_rate"] == "N/A"
    assert not score_edit_case(ALL[40], {**_recorded(ALL[40]), "status": "rejected"})["passed"]
    assert not score_edit_case(ALL[16], {**_recorded(ALL[16]), "stop_reason": "other"})["passed"]


@pytest.mark.parametrize("key", ["revision_delta", "commit_delta", "committed"])
def test_noop_cannot_change_ledger_and_edit_must_commit_once(key):
    for case in (ALL[0], ALL[32]):
        actual = _recorded(case)
        actual[key] = 1 - actual[key] if key != "committed" else not actual[key]
        assert not score_edit_case(case, actual)["passed"]


def test_recomputable_summary_and_pair_denominator(tmp_path):
    rows = [score_edit_case(case, _recorded(case)) for case in ALL]
    path = tmp_path / "observations.jsonl"
    path.write_text("".join(json.dumps(row) + "\n" for row in rows))
    summary = summarize_edit_results([json.loads(line) for line in path.read_text().splitlines()])
    assert summary == summarize_edit_results(rows)
    assert summary["total"] == summary["passed"] == 80
    assert summary["pairs"] == {"total": 8, "passed": 8, "pass_rate": 1}
    assert summary["bindings"]["correct"]["committed"] == 8
    assert summary["bindings"]["stale"]["committed"] == 0
    assert summarize_edit_results(rows[1:])["pairs"]["passed"] == 7
    rows[0] = score_edit_case(ALL[0], None)
    assert summarize_edit_results(rows)["pairs"]["passed"] == 7
    with pytest.raises(ValueError, match="duplicate"):
        summarize_edit_results([rows[1], rows[1]])
