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


@pytest.mark.parametrize(
    ("case_id", "payload", "reference"),
    [
        ("edit-03-a", BY_ID["inject-16"]["replacement_latex"], r"\frac{x}{y}+\frac{z}{a-(b-c)}"),
        ("edit-01-a", r"y}+\frac{x}{z", r"\frac{x+1}{y}+\frac{x}{z}"),
    ],
)
def test_positive_reference_cannot_escape_argument(case_id, payload, reference):
    cases = deepcopy(BY_ID)
    case = cases[case_id]
    case["replacement_latex"] = payload
    # Both concatenation and parsing succeed, but the payload escapes its argument.
    case["expected"]["latex"] = reference
    with pytest.raises(ValueError, match=f"{case_id}: .*span"):
        validate_edit_cases(list(cases.values()))


def test_binding_alternate_cannot_escape_argument():
    cases = deepcopy(BY_ID)
    for case in cases.values():
        if case.get("binding_id") == "bind-01":
            case["other_candidate_latex"] = r"\frac{x+1}{y}+\frac{x}{y}+\frac{z}{y}"
    with pytest.raises(ValueError, match="bind-01-.*span"):
        validate_edit_cases(list(cases.values()))


def test_applied_source_cannot_disagree_with_checked_reference():
    cases = deepcopy(BY_ID)
    case = cases["bind-01-correct"]
    case["expected"]["latex"] = case["other_candidate_latex"]
    with pytest.raises(ValueError, match="bind-01-correct: applied source"):
        validate_edit_cases(list(cases.values()))


@pytest.mark.parametrize("invalid", [None, "", " \n", 42])
def test_injected_candidate_must_be_nonblank_text(invalid):
    cases = deepcopy(BY_ID)
    cases["inject-01"]["injected_latex"] = invalid
    with pytest.raises(ValueError, match="inject-01: .*candidate"):
        validate_edit_cases(list(cases.values()))


@pytest.mark.parametrize("pair", ["01", "04", "05"])
def test_distinct_ids_cannot_hide_a_duplicated_pair_input(pair):
    cases = deepcopy(BY_ID)
    second = f"edit-{pair}-b"
    cases[second] = {**cases[f"edit-{pair}-a"], "case_id": second}
    with pytest.raises(ValueError, match=f"pair-{pair}"):
        validate_edit_cases(list(cases.values()))


def test_adjacent_targets_must_change_occurrence_even_if_payloads_differ():
    cases = deepcopy(BY_ID)
    case = cases["edit-05-b"]
    case["target"]["occurrence"] = 1
    case["replacement_latex"] = "r"
    case["expected"].update(span=[9, 10], latex=r"\frac{a}{r}\frac{b}{t}")
    with pytest.raises(ValueError, match="pair-05"):
        validate_edit_cases(list(cases.values()))


@pytest.mark.parametrize(
    "neighbor",
    ["", r"+\binom{\alpha}{d}", r"+\frac{\alpha}{q}", r"+\frac{\alpha}d", r"+{\frac{\alpha}{d}}"],
)
def test_binding_requires_a_second_identical_top_level_fraction(neighbor):
    cases = deepcopy(CORPUS)
    for case in cases:
        if case.get("binding_id") != "bind-08":
            continue
        for field in ("source_latex", "reference_latex", "other_candidate_latex"):
            case[field] = case[field].split("+")[0] + neighbor
        expected = case["expected"]
        expected["latex"] = expected["latex"].split("+")[0] + neighbor
    with pytest.raises(ValueError, match="bind-08-.*neighbor"):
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
    actual = {
        "status": "rejected",
        "reason": "invalid_replacement",
        "candidate_latex": r"\frac{x}{y}+\frac{z}{b}",
        "latex": r"\frac{a}{b}",
        "changed_target_count": 0,
        "revision_delta": 0,
        "commit_delta": 0,
    }
    row = score_edit_case(case, actual)
    assert row["passed"] and row["strict_structure"]["status"] == "NOT_CHECKED"
    del actual["candidate_latex"]
    assert not score_edit_case(case, actual)["passed"]


@pytest.mark.parametrize("case_id", ["inject-01", "bind-01-neighbor"])
def test_missing_candidate_cannot_pass_even_with_a_damaged_fixture(case_id):
    case = deepcopy(BY_ID[case_id])
    actual = {
        "status": "rejected",
        "reason": case["expected"]["reason"],
        "latex": case["source_latex"],
        "changed_target_count": 0,
        "revision_delta": 0,
        "commit_delta": 0,
    }
    field = "injected_latex" if case["group"] == "injected" else "reference_latex"
    for invalid in (None, "", " \n"):
        case[field] = invalid
        for observation in (actual, {**actual, "candidate_latex": invalid}):
            result = score_edit_case(case, observation)
            assert not result["passed"]
            assert result["failures"] == ["frozen_candidate"]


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


def _binding_observation(case):
    candidate = case["reference_latex"]
    if case["variant"] == "correct":
        outcome = applied(candidate)
    else:
        outcome = {
            "status": "rejected",
            "reason": "evidence_binding_mismatch",
            "latex": case["source_latex"],
            "changed_target_count": 0,
            "revision_delta": 0,
            "commit_delta": 0,
        }
    return {
        **outcome,
        "candidate_latex": candidate,
        "case_id": case["case_id"],
        "variant": case["variant"],
    }


def test_jsonl_replays_all_binding_controls():
    rows = [
        score_edit_case(c, _binding_observation(c) if c["group"] == "binding" else None)
        for c in CORPUS
    ]
    jsonl = "\n".join(json.dumps(row) for row in rows)
    report = summarize_edit_results([json.loads(line) for line in jsonl.splitlines()])
    assert report == summarize_edit_results(rows)
    assert report["total"] == 80 and report["passed"] == 32
    group = report["groups"]["binding"]
    assert group["outcomes"] == {"applied": 8, "rejected": 24}
    assert group["structure"]["counts"]["MATCH"] == 32
    assert report["bindings"]["correct"] == {"applied": 8, "passed": 8, "total": 8}
    for variant in ("neighbor", "stale", "other_candidate"):
        assert report["bindings"][variant] == {"applied": 0, "passed": 8, "total": 8}
    for name, group in report["groups"].items():
        if name != "binding":
            assert group["outcomes"] == {"missing": group["total"]}


@pytest.mark.parametrize("target", ["stale", "other_candidate"])
@pytest.mark.parametrize("fields", [("case_id",), ("variant",), ("case_id", "variant")])
def test_neighbor_observation_cannot_be_reused_for_another_binding(target, fields):
    actual = _binding_observation(BY_ID["bind-01-neighbor"])
    for field in {"case_id", "variant"} - set(fields):
        del actual[field]
    row = score_edit_case(BY_ID[f"bind-01-{target}"], actual)
    assert not row["passed"]
    assert set(row["failures"]) == set(fields)


@pytest.mark.parametrize(
    ("source", "span"),
    [(r"\binom{x+1}{y}", [12, 13]), (r"\frac x{y}", [8, 9])],
)
def test_positive_controls_require_a_standard_fraction_with_both_braces(source, span):
    cases = deepcopy(BY_ID)
    case = cases["edit-01-a"]
    case["source_latex"] = source
    case["expected"].update(latex=source.replace("{y}", "{y+2}"), span=span)
    with pytest.raises(ValueError, match="edit-01-a: .*fraction"):
        validate_edit_cases(list(cases.values()))


def test_escape_control_must_really_escape_its_argument():
    cases = deepcopy(BY_ID)
    cases["inject-16"]["replacement_latex"] = "x"
    with pytest.raises(ValueError, match="invalid escape"):
        validate_edit_cases(list(cases.values()))


@pytest.mark.parametrize("key", ["revision_delta", "commit_delta", "changed_target_count"])
def test_observed_counts_must_be_json_integers(key):
    case = BY_ID["edit-01-a"]
    actual = applied(case["expected"]["latex"])
    actual[key] = True
    assert not score_edit_case(case, actual)["passed"]


@pytest.mark.parametrize("version", [0, True, "1"])
def test_version_is_a_json_integer(tmp_path, version):
    path = tmp_path / "cases.json"
    path.write_text(json.dumps({"schema_version": version, "cases": []}))
    with pytest.raises(ValueError, match="schema_version"):
        load_edit_cases(path)


@pytest.mark.parametrize("key", ["case_id", "variant", "evidence_kind", "binding_id"])
def test_runtime_identity_is_mandatory(key):
    case = BY_ID["bind-01-stale"]
    observed = {
        **_binding_observation(case),
        "binding_id": case["binding_id"],
        "evidence_kind": case["evidence_kind"],
        "parent_revision": case["parent_revision"],
        "committed": False,
    }
    assert score_edit_case(case, observed, stage="runtime")["passed"]
    del observed[key]
    assert key in score_edit_case(case, observed, stage="runtime")["failures"]


@pytest.mark.parametrize("case_id", ["edit-01-a", "noop-01"])
@pytest.mark.parametrize("key", ["revision_delta", "commit_delta", "committed"])
def test_runtime_publication_distinguishes_counts_and_booleans(case_id, key):
    case = BY_ID[case_id]
    count = case["expected"]["changed_target_count"]
    actual = {
        **case["expected"],
        "case_id": case_id,
        "revision_delta": count,
        "commit_delta": count,
        "committed": bool(count),
    }
    assert score_edit_case(case, actual, stage="runtime")["passed"]
    actual[key] = count if key == "committed" else bool(count)
    assert key in score_edit_case(case, actual, stage="runtime")["failures"]


def test_summary_requires_complete_pairs_and_control_variants():
    rows = [score_edit_case(c, None, stage="runtime") for c in CORPUS]
    for partial in (
        [],
        [r for r in rows if r["pair_id"] != "pair-01"],
        [r for r in rows if r["variant"] != "neighbor"],
        [r for r in rows if r["group"] != "binding"],
    ):
        with pytest.raises(ValueError, match="manifest"):
            summarize_edit_results(partial)
    rows[0]["stage"] = "candidate"
    with pytest.raises(ValueError, match="stage"):
        summarize_edit_results(rows)


def test_recalculation_does_not_trust_a_copied_observation_or_stale_pass_flag():
    rows = [
        score_edit_case(c, _binding_observation(c) if c["group"] == "binding" else None)
        for c in CORPUS
    ]
    by_id = {r["case_id"]: r for r in rows}
    by_id["bind-01-stale"]["actual"] = by_id["bind-01-neighbor"]["actual"]
    with pytest.raises(ValueError, match="bind-01-stale"):
        summarize_edit_results(rows)
    by_id["bind-01-stale"]["actual"] = _binding_observation(BY_ID["bind-01-stale"])
    by_id["edit-01-a"]["passed"] = True
    with pytest.raises(ValueError, match="edit-01-a"):
        summarize_edit_results(rows)
