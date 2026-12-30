"""Offline semantic-edit replay. Reference answers are read only by the scorer."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import math
import subprocess
import tempfile
from collections import Counter, defaultdict
from contextlib import ExitStack
from dataclasses import replace
from pathlib import Path
from time import perf_counter
from unittest.mock import patch

from semantic_edit_lib import (
    load_edit_cases,
    observation_identity,
    score_edit_case,
    summarize_edit_results,
    validate_edit_cases,
)

from texada.config import TeXadaConfig
from texada.runtime import FormulaState, execute_edit, issue_edit_grant
from texada.semantic.anchors import enumerate_edit_targets, source_digest
from texada.semantic.katex import shared_katex_parser
from texada.semantic.patch import PatchProposal, verify_patch_candidate
from texada.semantic.structure import NORMALIZATION_VERSION
from texada.tools import TeXToolset, ToolRouter

ROOT = Path(__file__).resolve().parents[1]


def _observe_binding(state, case, anchor, anchors, actual):
    """Alter exactly one association in one proof at the real commit boundary."""
    publish = state.publish_verified_edit
    variant = case["variant"]
    if variant == "correct":
        changes = {}
    elif variant == "neighbor":
        neighbor = next(
            a for a in anchors if a.role == anchor.role and a.occurrence != anchor.occurrence
        )
        changes = {"target_id": neighbor.anchor_id}
    elif variant == "stale":
        changes = {"parent_revision": state.revision - 1}
    elif variant == "other_candidate":
        changes = {"candidate_hash": source_digest(case["other_candidate_latex"])}
    else:
        raise ValueError(f"Unknown binding fault: {variant}")

    def observe_publication(*, evidence, **kwargs):
        actual["candidate_latex"] = kwargs["candidate_latex"]
        actual["parent_revision"] = kwargs["expected_revision"]
        if not changes:
            return publish(evidence=evidence, **kwargs)
        proofs = list(evidence)
        position = next(i for i, e in enumerate(proofs) if e.kind == case["evidence_kind"])
        original = proofs[position]
        changed = replace(original.binding, **changes)
        if changed == original.binding:
            raise ValueError("Fault did not change the binding")
        proofs[position] = replace(original, binding=changed)
        return publish(evidence=tuple(proofs), **kwargs)

    return patch.object(state, "publish_verified_edit", observe_publication)


async def observe(case, tools):
    source = case["source_latex"]
    actual = observation_identity(case)
    if case["group"] == "binding":
        # Build real earlier revisions. Only the proof's parent number is
        # changed for a stale control, leaving every other field intact.
        parent = case["parent_revision"]
        state = FormulaState()
        for revision in range(1, parent + 1):
            state.revise(
                source if (parent - revision) % 2 == 0 else "t",
                expected_revision=state.revision,
                origin="fixture",
            )
    else:
        state = FormulaState(source)
    before = state.to_dict()
    start = perf_counter()
    index = enumerate_edit_targets(state.snapshot())
    selection = index.select(**case["target"])
    anchor = selection.anchor
    times = {"locate": (perf_counter() - start) * 1000}
    if anchor is None:
        status = "unsupported" if index.stop_reason else "rejected"
        reason, committed, checks = selection.stop_reason, False, ()
    else:
        started = perf_counter()
        grant = issue_edit_grant(state, anchor, edit_id=case["case_id"])
        times["grant"] = (perf_counter() - started) * 1000
        proposal = PatchProposal(
            expected_revision=state.revision,
            target_id=anchor.anchor_id,
            operation=case["operation"],
            replacement_latex=case["replacement_latex"],
        )
        with ExitStack() as stack:
            if case["group"] == "injected":
                splice = stack.enter_context(
                    patch("texada.semantic.patch._splice", return_value=case["injected_latex"])
                )
            if case["group"] == "binding":
                stack.enter_context(_observe_binding(state, case, anchor, index.anchors, actual))
            result = await execute_edit(state, grant=grant, proposal=proposal, tools=tools)
        if case["group"] == "injected":
            if splice.call_count == 1:
                actual.update(candidate_latex=splice.return_value, injection_path="splice")
            elif not splice.called and result.stop_reason == "invalid_replacement":
                # An escaping operand cannot reach _splice. Probe the independent
                # verifier directly as well and report this path separately.
                candidate = case["injected_latex"]
                verdict = verify_patch_candidate(state.snapshot(), anchor, proposal, candidate)
                if verdict.ok or verdict.stop_reason != result.stop_reason:
                    raise AssertionError("host and verifier disagree on escaping replacement")
                actual.update(candidate_latex=candidate, injection_path="pre_splice")
            else:
                raise AssertionError(f"{case['case_id']}: injection did not run exactly once")
        status, reason, committed = result.status, result.stop_reason, result.committed
        checks = result.checks
        times.update(result.trace)
    if not committed and state.to_dict() != before:
        raise AssertionError(f"{case['case_id']}: unsuccessful edit mutated the ledger")
    if committed and (not state.committed or len(state.ledger.evidence) != 8):
        raise AssertionError(f"{case['case_id']}: incomplete publication")
    times["total"] = (perf_counter() - start) * 1000
    return {
        **actual,
        "status": status,
        "reason": reason,
        "changed_target_count": int(state.latex != source),
        "latex": state.latex,
        "committed": committed,
        "revision_delta": len(state.ledger.revisions) - len(before["revisions"]),
        "commit_delta": len(state.ledger.commits) - len(before["commits"]),
        "checks": list(checks),
        "timings_ms": {k: round(v, 6) for k, v in times.items()},
    }


def timing_summary(rows):
    stages = defaultdict(list)
    for row in rows:
        for name, value in row["actual"]["timings_ms"].items():
            stages[name].append(value)
    return {
        name: {
            "n": len(samples),
            **{f"p{p}": sorted(samples)[math.ceil(p * len(samples) / 100) - 1] for p in (50, 95)},
        }
        for name, samples in stages.items()
    }


async def replay(cases_path: Path, bindings_path: Path, output_dir: Path):
    cases = load_edit_cases(cases_path) + load_edit_cases(bindings_path)
    validate_edit_cases(cases)
    rows = []
    with tempfile.TemporaryDirectory() as tmp:
        tools = ToolRouter(TeXToolset(TeXadaConfig(data_dir=Path(tmp))))
        for case in cases:
            actual = await observe(case, tools)
            rows.append(score_edit_case(case, actual, stage="runtime"))
    if [row["case_id"] for row in rows] != [case["case_id"] for case in cases]:
        raise ValueError("Manifest and observed case IDs differ")
    summary = summarize_edit_results(rows)
    git = subprocess.run(
        ["git", "rev-parse", "HEAD"],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
    )
    summary.update(
        {
            "commit": git.stdout.strip() or None,
            "parser": "katex-" + shared_katex_parser().parse("x").version,
            "normalization": NORMALIZATION_VERSION,
            "fixtures_sha256": {
                path.name: hashlib.sha256(path.read_bytes()).hexdigest()
                for path in (cases_path, bindings_path)
            },
            "model_calls": 0,
            "injection_paths": dict(
                Counter(
                    row["actual"]["injection_path"] for row in rows if row["group"] == "injected"
                )
            ),
            "timings_ms": timing_summary(rows),
        }
    )
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "results.jsonl").write_text(
        "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows),
        encoding="utf-8",
    )
    (output_dir / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cases", type=Path, required=True)
    parser.add_argument("--bindings", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    summary = asyncio.run(replay(args.cases, args.bindings, args.output_dir))
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    raise SystemExit(int(summary["total"] != summary["passed"]))
