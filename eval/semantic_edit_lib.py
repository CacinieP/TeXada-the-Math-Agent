"""Offline, answer-side checks for the frozen alpha.1 edit corpus (#107)."""

from __future__ import annotations

import json
from collections import Counter
from copy import deepcopy
from pathlib import Path

from structural_match import compare_structure, summarize_structure

from texada.semantic.katex import shared_katex_parser

CASES = Path(__file__).with_name("semantic_edit_cases.json")
BINDINGS = Path(__file__).with_name("semantic_edit_bindings.json")
PAIR_CATEGORIES = (
    "sign",
    "script_roles",
    "grouping",
    "repeated_fraction",
    "adjacent_target",
    "surrounding_operator",
    "replacement_length",
    "source_spelling",
)
EVIDENCE_KINDS = (
    "edit_target",
    "edit_authorization",
    "edit_payload",
    "source_preservation",
    "structure_preservation",
    "mutation_scope",
    "compile_tex",
    "render_math",
)
VARIANTS = ("correct", "neighbor", "stale", "other_candidate")

# Keep the denominator independent of the files found on disk.
MANIFEST = {
    **{f"edit-{i:02}-{side}": "positive" for i in range(1, 9) for side in "ab"},
    **{f"inject-{i:02}": "injected" for i in range(1, 17)},
    **{f"noop-{i:02}": "noop" for i in range(1, 9)},
    **{f"boundary-{i:02}": "boundary" for i in range(1, 9)},
    **{f"bind-{i:02}-{variant}": "binding" for i in range(1, 9) for variant in VARIANTS},
}


def load_edit_cases(path: Path | str) -> list[dict]:
    """Load one v1 file, expanding each shared binding input into four observations."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if (
        not isinstance(data, dict)
        or type(data.get("schema_version")) is not int
        or data["schema_version"] != 1
    ):
        raise ValueError(f"{path}: expected schema_version 1")
    if isinstance(data.get("cases"), list) and "binding_groups" not in data:
        return data["cases"]
    if "cases" in data or not isinstance(data.get("binding_groups"), list):
        raise ValueError(f"{path}: expected one of cases or binding_groups")

    cases = []
    for group in data["binding_groups"]:
        common = {k: v for k, v in group.items() if k != "variants"}
        variants = group["variants"]
        if Counter(v["variant"] for v in variants) != Counter(VARIANTS):
            raise ValueError(f"{group['binding_id']}: missing or duplicate variant")
        for variant in variants:
            expected = variant["expected"].copy()
            expected["span"] = group["span"].copy()
            use_reference = variant["variant"] == "correct"
            expected["latex"] = group["reference_latex" if use_reference else "source_latex"]
            cases.append(
                {
                    **deepcopy(common),
                    "group": "binding",
                    "case_id": variant["case_id"],
                    "variant": variant["variant"],
                    "expected": expected,
                }
            )
    return cases


STAGES = ("recorded", "candidate", "runtime")
IDENTITY_FIELDS = ("case_id", "variant", "binding_id", "evidence_kind")


def observation_identity(case: dict) -> dict:
    return {k: case[k] for k in IDENTITY_FIELDS if case.get(k) is not None}


def _check_manifest(records: list[dict], *, stage: str = "recorded") -> None:
    if stage not in STAGES:
        raise ValueError(f"unknown edit stage: {stage}")
    required = {k for k, v in MANIFEST.items() if stage != "candidate" or v != "binding"}
    if any(not isinstance(row.get("case_id"), str) for row in records):
        raise ValueError("edit manifest: invalid case ID")
    ids = Counter(row["case_id"] for row in records)
    if ids != Counter(required):
        missing = sorted(required - ids.keys())
        extra = sorted(key for key, n in ids.items() if n != 1 or key not in required)
        raise ValueError(f"edit manifest: missing={missing}, extra or duplicate={extra}")
    for row in records:
        case_id = row["case_id"]
        if MANIFEST[case_id] != row["group"]:
            raise ValueError(f"{case_id}: wrong group")
        if row["group"] == "positive" and row.get("pair_id") != "pair-" + case_id.split("-")[1]:
            raise ValueError(f"{case_id}: wrong pair")
        if row["group"] == "binding":
            _, number, variant = case_id.split("-")
            if row.get("variant") != variant:
                raise ValueError(f"{case_id}: wrong variant")
            if (
                row.get("binding_id") != f"bind-{number}"
                or row.get("evidence_kind") != EVIDENCE_KINDS[int(number) - 1]
            ):
                raise ValueError(f"{case_id}: wrong binding group or evidence kind")
        elif any(row.get(k) is not None for k in ("variant", "binding_id", "evidence_kind")):
            raise ValueError(f"{case_id}: unexpected binding metadata")


def _check_pair(a: dict, b: dict) -> None:
    """Different IDs alone do not establish a contrast."""
    if a["category"] in {"repeated_fraction", "adjacent_target"}:
        if (
            a["source_latex"] != b["source_latex"]
            or a["replacement_latex"] != b["replacement_latex"]
            or a["target"]["role"] != b["target"]["role"]
            or {a["target"]["occurrence"], b["target"]["occurrence"]} != {1, 2}
        ):
            raise ValueError(f"{a['pair_id']}: only the target occurrence should differ")
    elif a["source_latex"] == b["source_latex"] or a["target"] != b["target"]:
        raise ValueError(f"{a['pair_id']}: expected distinct sources with the same target")


def _fraction_arguments(source: str, fraction: dict) -> tuple[str, str]:
    """KaTeX uses genfrac for binomials and unbraced fractions as well."""
    if (
        fraction.get("hasBarLine") is not True
        or fraction.get("continued")
        or any(fraction.get(key) is not None for key in ("leftDelim", "rightDelim", "barSize"))
    ):
        raise ValueError("expected a standard fraction")
    raw = source.encode("utf-16-le")
    previous = 0
    parts = []
    for field in ("numer", "denom"):
        node = fraction[field]
        if node.get("type") != "ordgroup" or not node.get("loc"):
            raise ValueError("fraction requires two braced arguments")
        start, end = node["loc"]["start"], node["loc"]["end"]
        if not 0 <= previous <= start < end <= len(raw) // 2:
            raise ValueError("invalid fraction locations")
        gap = raw[2 * previous : 2 * start].decode("utf-16-le")
        if field == "numer" and not gap.rstrip().endswith(r"\frac"):
            raise ValueError("expected a literal fraction")
        if field == "denom" and gap.strip():
            raise ValueError("unexpected tokens between arguments")
        part = raw[2 * start : 2 * end].decode("utf-16-le")
        if not (part.startswith("{") and part.endswith("}") and part[1:-1].strip()):
            raise ValueError("fraction requires two nonempty braced arguments")
        parts.append(part)
        previous = end
    return parts[0], parts[1]


def _check_authored_span(
    source: str, target: dict, span: list[int], *, require_neighbor: bool = False
) -> None:
    """Audit an existing annotation against raw KaTeX. Never derive gold spans from it."""
    start, end = span
    if not (
        type(start) is int
        and type(end) is int
        and 0 < start < end < len(source)
        and source[start - 1] == "{"
        and source[end] == "}"
    ):
        raise ValueError("invalid authored span")
    parsed = shared_katex_parser().parse(source)
    fractions = [node for node in parsed.ast if node["type"] == "genfrac"]
    if not parsed.ok or target["occurrence"] > len(fractions):
        raise ValueError("missing annotated fraction")
    try:
        arguments = [_fraction_arguments(source, node) for node in fractions]
    except ValueError as exc:
        if require_neighbor:
            raise ValueError(f"invalid neighbor control: {exc}") from exc
        raise
    if require_neighbor and (len(arguments) != 2 or arguments[0] != arguments[1]):
        raise ValueError("neighbor control requires exactly two identical fractions")
    fraction = fractions[target["occurrence"] - 1]
    field = "numer" if target["role"] == "numerator" else "denom"
    # The authored span excludes braces and counts code points. Raw loc includes
    # braces and counts JS code units. Compare in the parser's native units.
    if fraction[field].get("loc") != {
        "start": len(source[: start - 1].encode("utf-16-le")) // 2,
        "end": len(source[: end + 1].encode("utf-16-le")) // 2,
    }:
        raise ValueError("authored span does not match target role and occurrence")


def _check_case(case: dict) -> None:
    case_id, group = case["case_id"], case["group"]
    source, payload = case["source_latex"], case["replacement_latex"]
    target, expected = case["target"], case["expected"]
    if not source.strip() or not payload.strip() or case["operation"] != "replace_subtree":
        raise ValueError("invalid edit input")
    if type(target["occurrence"]) is not int or target["occurrence"] < 1:
        raise ValueError("invalid occurrence")
    if target["role"] not in {"numerator", "denominator"}:
        raise ValueError("invalid role")
    provenance = case["provenance"]
    if not provenance["kind"].strip() or not provenance["review_status"].strip():
        raise ValueError("missing provenance")

    number = int(case_id.split("-")[1])
    if group == "positive":
        if case["category"] != PAIR_CATEGORIES[number - 1]:
            raise ValueError("wrong pair or category")
        status = "applied"
    elif group == "binding":
        if (
            case["binding_id"] != f"bind-{number:02}"
            or case["evidence_kind"] != EVIDENCE_KINDS[number - 1]
            or type(case["parent_revision"]) is not int
            or case["parent_revision"] < 2
        ):
            raise ValueError("wrong binding group or variant")
        status = "applied" if case["variant"] == "correct" else "rejected"
        if status == "rejected" and expected["reason"] != "evidence_binding_mismatch":
            raise ValueError("wrong binding rejection reason")
    elif group == "noop":
        status = "unchanged"
    elif group == "boundary":
        status = "rejected" if number in (4, 5) else "unsupported"
    else:
        status = "rejected"
        injected = case.get("injected_latex")
        if not isinstance(injected, str) or not injected.strip():
            raise ValueError("missing injected candidate")
        if injected in (source, case.get("reference_latex")):
            raise ValueError("injection must differ from source and authorized reference")

    if (
        expected["status"] != status
        or type(expected["changed_target_count"]) is not int
        or expected["changed_target_count"] != int(status == "applied")
    ):
        raise ValueError("wrong expected outcome")
    if status in {"rejected", "unsupported"} and not expected["reason"].strip():
        raise ValueError("missing stop reason")
    if status != "applied" and expected["latex"] != source:
        raise ValueError("non-applied edit changed source")

    if group == "boundary":
        return
    repeated = group == "binding" or case.get("category") == "repeated_fraction"
    _check_authored_span(source, target, expected["span"], require_neighbor=repeated)
    start, end = expected["span"]
    if compare_structure(source, source).status != "MATCH":
        raise ValueError("unsupported source")
    if group == "injected" and compare_structure(injected, injected).status != "MATCH":
        raise ValueError("unparseable injected candidate")
    if case_id == "inject-16":  # Escaping the argument has no authorized full reference.
        if (
            "reference_latex" in case
            or expected["reason"] != "invalid_replacement"
            or source[:start] + payload + source[end:] != injected
            or shared_katex_parser().parse(payload).ok
        ):
            raise ValueError("invalid escape control")
        return
    reference = case.get("reference_latex", expected["latex"])
    if status == "applied" and reference != expected["latex"]:
        raise ValueError("applied source differs from authorized reference")
    # Check consistency of independently authored fields. Never construct a gold
    # output from parser locations or from a candidate supplied by the editor.
    if reference != source[:start] + payload + source[end:]:
        raise ValueError("authored span, payload and full reference disagree")
    if (reference == source) != (group == "noop"):
        raise ValueError("wrong no-op classification")
    if compare_structure(reference, reference).status != "MATCH":
        raise ValueError("unsupported reference")
    # A payload can close its argument and start a second, valid fraction.
    # Its entire extent must still be the same argument in the full reference.
    _check_authored_span(reference, target, [start, start + len(payload)])
    if group == "binding":
        other = case["other_candidate_latex"]
        if (
            other == source
            or not other.startswith(source[:start])
            or not other.endswith(source[end:])
            or compare_structure(other, reference).status != "DIFFERENT"
        ):
            raise ValueError("invalid alternate candidate")
        _check_authored_span(other, target, [start, len(other) - len(source[end:])])


def validate_edit_cases(cases: list[dict]) -> None:
    """Validate the combined corpus, independently of recorded results."""
    _check_manifest(cases)
    groups = {}
    for case in cases:
        try:
            _check_case(case)
            if case["group"] == "binding":
                common = {
                    k: v for k, v in case.items() if k not in {"case_id", "variant", "expected"}
                }
                if common != groups.setdefault(case["binding_id"], common):
                    raise ValueError("binding controls must share the same input")
        except (KeyError, ValueError, TypeError, AttributeError) as exc:
            raise ValueError(f"{case['case_id']}: {exc}") from exc
    by_id = {case["case_id"]: case for case in cases}
    for i in range(1, len(PAIR_CATEGORIES) + 1):
        _check_pair(by_id[f"edit-{i:02}-a"], by_id[f"edit-{i:02}-b"])


def score_edit_case(case: dict, actual: dict | None, *, stage: str = "recorded") -> dict:
    """Grade an observation; latex is the final source, not an unadopted candidate."""
    if stage not in STAGES or (stage == "candidate" and case["group"] == "binding"):
        raise ValueError(f"{case['case_id']}: invalid stage {stage}")
    expected = case["expected"]
    observed = actual or {}
    status = observed.get("status", "missing")
    latex = observed.get("latex")
    applied = expected["status"] == "applied"
    failures = []
    if not actual:
        failures.append("missing_result")
    for key in IDENTITY_FIELDS:
        if (stage != "recorded" or key in observed) and observed.get(key) != case.get(key):
            failures.append(key)
    expected_status = "verified" if applied and stage == "candidate" else expected["status"]
    if status != expected_status:
        failures.append("status")
    if expected.get("reason") != observed.get("reason"):
        failures.append("reason")
    if (
        type(observed.get("changed_target_count")) is not int
        or observed["changed_target_count"] != expected["changed_target_count"]
    ):
        failures.append("changed_target_count")
    if latex != expected["latex"]:
        failures.append("exact_source")
    if stage != "candidate":
        for key in ("revision_delta", "commit_delta"):
            if type(observed.get(key)) is not int or observed[key] != int(applied):
                failures.append(key)
    if (stage == "runtime" or "committed" in observed) and observed.get("committed") is not applied:
        failures.append("committed")

    if stage == "runtime" and case["group"] == "binding":
        if type(observed.get("parent_revision")) is not int or (
            observed["parent_revision"] != case["parent_revision"]
        ):
            failures.append("parent_revision")

    # Misbound evidence can accompany a perfectly correct candidate. Compare
    # candidates only where there is an explicit full reference for them.
    if case["group"] in {"binding", "injected"}:
        candidate = observed.get("candidate_latex")
        reference = case.get("reference_latex")
        fixed = case.get("injected_latex") if case["group"] == "injected" else reference
        if not isinstance(candidate, str) or not candidate.strip() or candidate != fixed:
            failures.append("frozen_candidate")
    elif case["group"] == "boundary":
        candidate = reference = None
    else:
        candidate, reference = latex, expected["latex"]
    strict = compare_structure(candidate, reference)
    if (applied or case["group"] == "noop") and strict.status != "MATCH":
        failures.append("structure")

    return {
        "case_id": case["case_id"],
        "group": case["group"],
        "pair_id": case.get("pair_id"),
        "variant": case.get("variant"),
        "binding_id": case.get("binding_id"),
        "evidence_kind": case.get("evidence_kind"),
        "stage": stage,
        "parent_revision": case.get("parent_revision"),
        "expected_status": expected_status,
        "expected": deepcopy(expected),
        "reference_latex": case.get("reference_latex"),
        "injected_latex": case.get("injected_latex"),
        "actual": deepcopy(actual),
        "actual_status": status,
        "reason": observed.get("reason"),
        "strict_structure": strict.to_dict(),
        "passed": not failures,
        "failures": failures,
    }


def summarize_edit_results(rows: list[dict]) -> dict:
    """Recompute the report from JSONL rows only. Missing cases need explicit rows."""
    stages = {row.get("stage") for row in rows}
    if len(stages) != 1:
        raise ValueError("edit manifest: require exactly one stage")
    stage = stages.pop()
    _check_manifest(rows, stage=stage)
    # The row carries the answer-side inputs as well as the raw observation.
    # Regrade so a copied observation cannot inherit an unrelated passing flag.
    for row in rows:
        if "expected" not in row or "actual" not in row or type(row.get("passed")) is not bool:
            raise ValueError(f"{row['case_id']}: incomplete score row")
        rescored = score_edit_case(row, row["actual"], stage=stage)
        if any(
            row.get(k) != rescored[k]
            for k in (
                "actual_status",
                "expected_status",
                "reason",
                "failures",
                "passed",
                "strict_structure",
            )
        ):
            raise ValueError(f"{row['case_id']}: score disagrees with observation")
    by_id = {row["case_id"]: row for row in rows}
    totals = {}
    for group in sorted({r["group"] for r in rows}):
        subset = [r for r in rows if r["group"] == group]
        structure = summarize_structure(subset)
        if structure["match_rate_comparable"] is None:
            structure["match_rate_comparable"] = "N/A"
        totals[group] = {
            "passed": sum(r["passed"] for r in subset),
            "total": len(subset),
            "outcomes": dict(Counter(r["actual_status"] for r in subset)),
            "structure": structure,
        }
    pairs = [all(by_id[f"edit-{i:02}-{side}"]["passed"] for side in "ab") for i in range(1, 9)]
    bindings = {}
    for variant in VARIANTS if stage != "candidate" else ():
        subset = [by_id[f"bind-{i:02}-{variant}"] for i in range(1, 9)]
        bindings[variant] = {
            "applied": sum(r["actual_status"] == "applied" for r in subset),
            "passed": sum(r["passed"] for r in subset),
            "total": len(subset),
        }
        if stage == "runtime":
            bindings[variant]["committed"] = sum(
                (r["actual"] or {}).get("committed") is True for r in subset
            )
    return {
        "stage": stage,
        "statuses": dict(Counter(r["actual_status"] for r in rows)),
        "total": len(rows),
        "passed": sum(r["passed"] for r in rows),
        "groups": totals,
        "pairs": {"passed": sum(pairs), "total": len(pairs)},
        "bindings": bindings,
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
    selection = index.select(**case["target"])
    anchor = selection.anchor
    actual = observation_identity(case)
    if anchor is None:
        actual.update(
            status="unsupported" if index.stop_reason else "rejected",
            reason=selection.stop_reason,
            latex=source,
            changed_target_count=0,
        )
        return score_edit_case(case, actual, stage="candidate")
    proposal = PatchProposal(
        expected_revision=snapshot.revision,
        target_id=anchor.anchor_id,
        operation=case["operation"],
        replacement_latex=case["replacement_latex"],
    )
    if case["group"] == "injected":
        # Verify frozen injections directly, even for an escaping payload that
        # a normal host would reject before constructing a candidate.
        latex = actual["candidate_latex"] = case["injected_latex"]
        verification = verify_patch_candidate(snapshot, anchor, proposal, latex)
        status = "verified" if verification.ok else "rejected"
        reason = verification.stop_reason
        if not verification.ok:
            latex = source
    else:
        grant = EditGrant(
            case["case_id"],
            snapshot.state_id,
            snapshot.revision,
            snapshot.source_hash,
            anchor.anchor_id,
            "replace_subtree",
        )
        result = apply_patch(snapshot, anchor, grant, proposal)
        status, reason, verification = result.status, result.stop_reason, result.verification
        latex = result.candidate.latex if result.candidate else source
    actual.update(
        status=status, reason=reason, latex=latex, changed_target_count=int(latex != source)
    )
    if verification:
        actual.update(
            parser=verification.parser,
            role_path=verification.role_path,
            checks=dict(verification.checks),
        )
    return score_edit_case(case, actual, stage="candidate")
