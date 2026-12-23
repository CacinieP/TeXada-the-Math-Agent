"""Fixture and scorer controls only. These observations never run an editor."""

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
from structural_match import compare_structure

CORPUS = load_edit_cases(CASES) + load_edit_cases(BINDINGS)
BY_ID = {case["case_id"]: case for case in CORPUS}


def test_frozen_edit_manifest_and_authored_references():
    assert len(load_edit_cases(CASES)) == 48
    assert len(load_edit_cases(BINDINGS)) == 32
    validate_edit_cases(CORPUS)


@pytest.mark.parametrize("mutation", ["missing", "duplicate", "group", "pair", "variant"])
def test_manifest_cannot_shrink_or_reassign_controls(mutation):
    cases = deepcopy(CORPUS)
    by_id = {case["case_id"]: case for case in cases}
    if mutation == "missing":
        cases.remove(by_id["edit-01-b"])
    elif mutation == "duplicate":
        cases[-1] = cases[-2]
    elif mutation == "group":
        by_id["noop-01"]["group"] = "positive"
    elif mutation == "pair":
        by_id["edit-01-b"]["pair_id"] = "pair-02"
    else:
        by_id["bind-04-stale"]["variant"] = "correct"
    with pytest.raises(ValueError):
        validate_edit_cases(cases)


@pytest.mark.parametrize("field", ["span", "reference", "provenance", "other_candidate"])
def test_reject_inconsistent_fixture_fields(field):
    cases = deepcopy(CORPUS)
    case = next(c for c in cases if c["case_id"] == "bind-01-correct")
    if field == "span":
        case["expected"]["span"] = [6, 9]  # right text, wrong fraction
    elif field == "reference":
        case["reference_latex"] = case["source_latex"]
    elif field == "provenance":
        case["provenance"]["review_status"] = ""
    else:
        case["other_candidate_latex"] = case["reference_latex"]
    with pytest.raises(ValueError, match="bind-01-correct"):
        validate_edit_cases(cases)


def test_version_is_required(tmp_path):
    path = tmp_path / "cases.json"
    path.write_text('{"schema_version": 2, "cases": []}', encoding="utf-8")
    with pytest.raises(ValueError, match="schema_version"):
        load_edit_cases(path)


@pytest.mark.parametrize(("field", "value"), [("occurrence", 1), ("role", "denominator")])
def test_correct_gold_text_cannot_hide_mislabeled_target(field, value):
    cases = deepcopy(CORPUS)
    case = next(c for c in cases if c["case_id"] == "edit-04-a")
    case["target"][field] = value
    with pytest.raises(ValueError, match="span does not match"):
        validate_edit_cases(cases)


def test_binding_variants_are_isolated_but_share_the_same_baseline():
    cases = deepcopy(CORPUS)
    group = {c["variant"]: c for c in cases if c.get("binding_id") == "bind-01"}
    group["neighbor"]["target"]["occurrence"] = 1
    assert group["correct"]["target"]["occurrence"] == 2
    group["neighbor"]["target"]["occurrence"] = 2
    group["neighbor"]["parent_revision"] += 1
    with pytest.raises(ValueError, match="same input"):
        validate_edit_cases(cases)


def applied(latex):
    return {
        "status": "applied",
        "latex": latex,
        "changed_target_count": 1,
        "revision_delta": 1,
        "commit_delta": 1,
    }


def test_same_text_in_two_fractions_requires_the_right_occurrence():
    case = BY_ID["edit-04-a"]
    right = score_edit_case(case, applied(r"\frac{x+1}{y}+\frac{x+3}{y}"))
    wrong = score_edit_case(case, applied(r"\frac{x+3}{y}+\frac{x+1}{y}"))
    assert right["passed"]
    assert not wrong["passed"]
    assert wrong["strict_structure"]["status"] == "DIFFERENT"


def test_matching_structure_does_not_excuse_an_outside_source_change():
    case = BY_ID["edit-08-b"]
    result = score_edit_case(case, applied(r"a \leq \frac{y}{w}"))
    assert result["strict_structure"]["status"] == "MATCH"
    assert result["failures"] == ["exact_source"]


def test_unsupported_comparison_and_absent_result_are_distinct_failures():
    case = BY_ID["edit-01-a"]
    unsupported = score_edit_case(case, applied(r"\phantom{x}"))
    missing = score_edit_case(case, None)
    assert unsupported["strict_structure"]["status"] == "UNSUPPORTED"
    assert missing["strict_structure"]["status"] == "NOT_CHECKED"
    assert missing["actual_status"] == "missing"
    assert not unsupported["passed"] and not missing["passed"]


def test_noop_cannot_create_a_revision_or_commit():
    case = BY_ID["noop-03"]
    actual = {
        "status": "unchanged",
        "latex": r"\frac{ x  + y }{z}",
        "changed_target_count": 0,
        "revision_delta": 0,
        "commit_delta": 0,
    }
    assert score_edit_case(case, actual)["passed"]
    for delta in ("revision_delta", "commit_delta"):
        assert not score_edit_case(case, {**actual, delta: 1})["passed"]


def test_rejected_injection_preserves_original_and_grades_the_frozen_candidate():
    case = BY_ID["inject-08"]
    actual = {
        "status": "rejected",
        "reason": "outside_source_changed",
        "candidate_latex": r"\frac{a}{y}+z",
        "latex": r"\frac{x}{y} + z",
        "changed_target_count": 0,
        "revision_delta": 0,
        "commit_delta": 0,
    }
    row = score_edit_case(case, actual)
    assert row["passed"] and row["strict_structure"]["status"] == "MATCH"
    for change in (
        {"candidate_latex": case["reference_latex"]},
        {"status": "unsupported"},
        {"reason": "payload_mismatch"},
        {"latex": actual["candidate_latex"]},
    ):
        assert not score_edit_case(case, {**actual, **change})["passed"]


def test_escape_control_is_compilable_but_has_no_authorized_reference():
    case = BY_ID["inject-16"]
    assert case["replacement_latex"] == r"x}{y}+\frac{z"
    assert compare_structure(case["injected_latex"], r"\frac{x}{y}+\frac{z}{b}").status == "MATCH"
    assert "reference_latex" not in case


def test_matching_candidate_does_not_excuse_stale_evidence():
    candidate = r"\frac{x+1}{y}+\frac{x+3}{y}"
    actual = {**applied(candidate), "candidate_latex": candidate}
    assert score_edit_case(BY_ID["bind-01-correct"], actual)["passed"]
    stale = score_edit_case(BY_ID["bind-01-stale"], actual)
    assert not stale["passed"]
    assert stale["strict_structure"]["status"] == "MATCH"


def test_jsonl_replays_pair_outcomes_with_missing_results(tmp_path):
    observations = {
        "edit-04-a": applied(r"\frac{x+1}{y}+\frac{x+3}{y}"),
        "edit-04-b": applied(r"\frac{x+3}{y}+\frac{x+1}{y}"),
        "edit-01-a": applied(r"\frac{x+1}{y+2}"),  # its partner is missing
        "boundary-01": {
            "status": "unsupported",
            "reason": "unsupported_argument_form",
            "latex": r"\frac1{b}",
            "changed_target_count": 0,
            "revision_delta": 0,
            "commit_delta": 0,
        },
        "boundary-05": {
            "status": "rejected",
            "reason": "target_resolution_failed",
            "latex": r"\frac{a}{b}+\frac{c}{d}",
            "changed_target_count": 0,
            "revision_delta": 0,
            "commit_delta": 0,
        },
    }
    rows = [score_edit_case(c, observations.get(c["case_id"])) for c in CORPUS]
    path = tmp_path / "observations.jsonl"
    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    report = summarize_edit_results([json.loads(line) for line in path.read_text().splitlines()])
    assert report == summarize_edit_results(rows)
    assert report["total"] == 80 and report["passed"] == 5
    assert report["pairs"] == {"passed": 1, "total": 8}
    assert report["groups"]["positive"]["outcomes"] == {"applied": 3, "missing": 13}
    assert report["groups"]["boundary"]["outcomes"] == {
        "unsupported": 1,
        "rejected": 1,
        "missing": 6,
    }
    assert report["bindings"]["stale"] == {"applied": 0, "passed": 0, "total": 8}


def test_absence_never_becomes_a_success_or_a_smaller_denominator():
    rows = [score_edit_case(c, None) for c in CORPUS]
    report = summarize_edit_results(rows)
    assert report["passed"] == 0
    for group in report["groups"].values():
        assert group["structure"]["counts"]["NOT_CHECKED"] == group["total"]
        assert group["structure"]["match_rate_comparable"] == "N/A"
    with pytest.raises(ValueError, match="manifest"):
        summarize_edit_results(rows[:-1])
    with pytest.raises(ValueError, match="manifest"):
        summarize_edit_results(rows[:-1] + [rows[0]])
    next(r for r in rows if r["case_id"] == "bind-01-neighbor")["variant"] = "stale"
    with pytest.raises(ValueError, match="variant"):
        summarize_edit_results(rows)
