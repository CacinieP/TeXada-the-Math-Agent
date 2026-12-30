"""Offline, authored references for fraction edits. No runtime imports this corpus."""
from __future__ import annotations

import json
from collections import Counter, defaultdict
from pathlib import Path

from structural_match import compare_structure, summarize_structure

CASES = Path(__file__).with_name("semantic_edit_cases.json")
BINDINGS = Path(__file__).with_name("semantic_edit_bindings.json")
GROUPS = {"edit": 16, "injection": 16, "noop": 8, "unsupported": 8, "binding": 32}
VARIANTS = ("correct", "adjacent", "stale", "other_candidate")
EVIDENCE = (
    "edit_target", "edit_authorization", "edit_payload", "source_preservation",
    "structure_preservation", "mutation_scope", "compile_tex", "render_math",
)


def load_edit_cases(path: Path | str) -> list[dict]:
    """Load one file. Validate the combined list before any replay."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if (not isinstance(data, dict) or type(data.get("schema_version")) is not int
            or data["schema_version"] != 1 or not isinstance(data.get("cases"), list)):
        raise ValueError("expected schema_version 1 and cases array")
    return data["cases"]


def _validate_reference(case: dict) -> None:
    source, target = case["source_latex"], case["target"]
    expected, group = case["expected"], case["group"]
    replacement = case["replacement_latex"]
    if (not source.strip() or not replacement.strip() or not case["category"].strip()
            or case["operation"] != "replace_subtree"
            or target["role"] not in ("numerator", "denominator")
            or type(target["occurrence"]) is not int or target["occurrence"] < 1
            or not case["provenance"]["kind"] or not case["provenance"]["review_status"]):
        raise ValueError("invalid source, target, operation or provenance")

    status = {
        "edit": "applied", "injection": "rejected", "noop": "unchanged",
        "unsupported": "unsupported",
        "binding": "applied" if case.get("variant") == "correct" else "rejected",
    }[group]
    changed = status == "applied"
    if (expected["status"] != status or type(expected["changed_target_count"]) is not int
            or expected["changed_target_count"] != int(changed)
            or (not changed and expected["latex"] != source)):
        raise ValueError("inconsistent outcome or target count")
    reason = expected["stop_reason"]
    if status in ("rejected", "unsupported"):
        if not isinstance(reason, str) or not reason.strip():
            raise ValueError("missing stop reason")
    elif reason is not None:
        raise ValueError("unexpected stop reason")
    if group == "unsupported":
        return

    start, end = target["editable_span"]
    if (type(start) is not int or type(end) is not int or not 0 < start < end < len(source)
            or source[start - 1] != "{" or source[end] != "}"
            or source[start:end] != target["expected_source"]):
        raise ValueError("incorrect authored interval")
    if (group == "noop") != (replacement == target["expected_source"]):
        raise ValueError("incorrect no-op classification")
    # Check the *authored* full answer. Neither target discovery nor a production
    # edit is used to generate its interval, replacement or reference text.
    if changed:
        answer = expected["latex"]
        if (answer[:start] != source[:start] or answer[start:start+len(replacement)] != replacement
                or answer[start+len(replacement):] != source[end:]):
            raise ValueError("reference differs outside the target or uses the wrong payload")
    expressions = {source, expected["latex"]}
    if group == "injection":
        if not case["injected_latex"] or case["injected_latex"] == source:
            raise ValueError("missing injected candidate")
        expressions.add(case["injected_latex"])
    for latex in expressions:
        if compare_structure(latex, latex).status != "MATCH":
            raise ValueError("unparseable source, answer or injection")


def validate_edit_cases(cases: list[dict]) -> None:
    """Check the 80 fixed IDs, both sides of each pair and every binding variant."""
    manifest = {f"{group}-frac-{i:03}": (group, i)
                for group, size in GROUPS.items() for i in range(1, size + 1)}
    if (len(cases) != len(manifest) or not all(isinstance(case, dict) for case in cases)
            or {case.get("case_id") for case in cases} != manifest.keys()):
        raise ValueError("missing, duplicate or unknown case ID")
    pairs = defaultdict(list)
    bindings = defaultdict(list)
    for case in cases:
        case_id = case["case_id"]
        group, number = manifest[case_id]
        try:
            if case["group"] != group:
                raise ValueError("wrong group for case ID")
            if group == "edit":
                if case["pair_id"] != f"pair-frac-{(number + 1) // 2:03}":
                    raise ValueError("wrong pair")
                pairs[case["pair_id"]].append(case)
            if group == "binding":
                idx, variant = divmod(number - 1, 4)
                if (case["binding_id"] != f"binding-group-{idx+1:03}"
                        or case["variant"] != VARIANTS[variant]
                        or case["evidence_kind"] != EVIDENCE[idx]):
                    raise ValueError("wrong binding group, variant or evidence")
                bindings[case["binding_id"]].append(case)
            _validate_reference(case)
        except (KeyError, TypeError, AttributeError, ValueError) as exc:
            raise ValueError(f"{case_id}: {exc}") from exc
    for pair_id, (left, right) in pairs.items():
        if (left["source_latex"] != right["source_latex"] or left["category"] != right["category"]
                or left["expected"]["latex"] == right["expected"]["latex"]):
            raise ValueError(f"{pair_id}: missing a contrast")
    for binding_id, rows in bindings.items():
        for field in ("source_latex", "target", "replacement_latex"):
            if any(row[field] != rows[0][field] for row in rows):
                raise ValueError(f"{binding_id}: changed {field} between variants")


def score_edit_case(case: dict, actual: dict | None, *, stage: str = "runtime") -> dict:
    """Score one observation, including an explicit row for absent results."""
    if stage not in ("candidate", "runtime") or (
        stage == "candidate" and case["group"] == "binding"
    ):
        raise ValueError("invalid stage for this fixture")
    observed = actual or {}
    expected = case["expected"]
    status = expected["status"]
    if stage == "candidate" and status == "applied":
        status = "verified"
    # Only a positive outcome has an edited formula to compare. Negative
    # outcomes must leave the original bytes intact, even for unsupported input.
    positive = status in ("verified", "applied", "unchanged")
    structure = compare_structure(observed.get("latex"), expected["latex"] if positive else "")
    checks = {
        "observed": bool(observed),
        "status": observed.get("status") == status,
        "stop_reason": observed.get("stop_reason") == expected["stop_reason"],
        "source_exact": observed.get("latex") == expected["latex"],
        "structure": not positive or structure.status == "MATCH",
    }
    if stage == "runtime":
        delta = expected["changed_target_count"]
        checks["committed"] = observed.get("committed") is bool(delta)
        for key in ("revision_delta", "commit_delta"):
            checks[key] = type(observed.get(key)) is int and observed[key] == delta
    return {
        "case_id": case["case_id"], "stage": stage, "group": case["group"],
        "pair_id": case.get("pair_id"), "binding_id": case.get("binding_id"),
        "variant": case.get("variant"), "evidence_kind": case.get("evidence_kind"),
        "category": case["category"], "expected": expected, "actual": actual,
        "strict_structure": structure.to_dict(), "checks": checks, "passed": all(checks.values()),
    }


def _counts(results: list[bool]) -> dict:
    total, passed = len(results), sum(results)
    return {"total": total, "passed": passed, "pass_rate": passed / total if total else "N/A"}


def summarize_edit_results(rows: list[dict]) -> dict:
    """Recompute all outcome counts from JSONL without assuming missing rows passed."""
    if len({row["case_id"] for row in rows}) != len(rows):
        raise ValueError("duplicate result ID")
    if len({row["stage"] for row in rows}) > 1:
        raise ValueError("cannot combine candidate and runtime results")
    pairs = defaultdict(list)
    for row in rows:
        if row["pair_id"]:
            pairs[row["pair_id"]].append(row["passed"])
    bindings = {}
    for variant in VARIANTS:
        matched = [row for row in rows if row["variant"] == variant]
        bindings[variant] = {
            **_counts([row["passed"] for row in matched]),
            "committed": sum((row["actual"] or {}).get("committed") is True for row in matched),
        }
    structure = summarize_structure(rows)
    for metric in ("match_rate_comparable", "comparable_coverage"):
        if structure[metric] is None:
            structure[metric] = "N/A"
    return {
        "stage": rows[0]["stage"] if rows else None,
        **_counts([row["passed"] for row in rows]),
        "groups": {g: _counts([row["passed"] for row in rows if row["group"] == g])
                   for g in GROUPS},
        "pairs": _counts([len(pair) == 2 and all(pair) for pair in pairs.values()]),
        "bindings": bindings,
        "statuses": dict(Counter((row["actual"] or {}).get("status", "missing") for row in rows)),
        "strict_structure": structure,
    }


def evaluate_candidate(case: dict) -> dict:
    """A3 replay with a synthetic grant, no FormulaState and no publication."""
    from texada.semantic.anchors import FormulaSnapshot, enumerate_edit_targets
    from texada.semantic.patch import (
        EditGrant,
        PatchProposal,
        apply_patch,
        verify_patch_candidate,
    )

    if case["group"] == "binding":
        raise ValueError("binding tests require the runtime")
    source = case["source_latex"]
    snapshot = FormulaSnapshot.create("a3", 1, source)
    index = enumerate_edit_targets(snapshot)
    if index.stop_reason:
        actual = {"status": "unsupported", "stop_reason": index.stop_reason, "latex": source}
        return score_edit_case(case, actual, stage="candidate")
    target = case["target"]
    (anchor,) = (a for a in index.anchors if a.role == target["role"]
                 and a.occurrence == target["occurrence"])
    proposal = PatchProposal(
        expected_revision=snapshot.revision, target_id=anchor.anchor_id,
        operation=case["operation"], replacement_latex=case["replacement_latex"],
    )
    if case["group"] == "injection":
        # Verify frozen injections directly, even for an escaping payload that
        # a normal host would reject before constructing a candidate.
        latex = case["injected_latex"]
        verification = verify_patch_candidate(snapshot, anchor, proposal, latex)
        status = "verified" if verification.ok else "rejected"
        reason = verification.stop_reason
        if not verification.ok:
            latex = source
    else:
        grant = EditGrant(case["case_id"], snapshot.state_id, snapshot.revision,
                          snapshot.source_hash, anchor.anchor_id, "replace_subtree")
        result = apply_patch(snapshot, anchor, grant, proposal)
        status, reason, verification = result.status, result.stop_reason, result.verification
        latex = result.candidate.latex if result.candidate else source
    actual = {"status": status, "stop_reason": reason, "latex": latex}
    if verification:
        actual.update(parser=verification.parser, role_path=verification.role_path,
                      checks=dict(verification.checks))
    return score_edit_case(case, actual, stage="candidate")
