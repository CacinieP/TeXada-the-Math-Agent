"""Deterministic local edits and independent, read-only candidate checks."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from texada.semantic.anchors import (
    FormulaSnapshot,
    SemanticAnchor,
    enumerate_edit_targets,
    resolve_anchor,
    source_digest,
)
from texada.semantic.diff import SemanticDiffer
from texada.semantic.model import SemanticDepthError
from texada.semantic.spans import SourceSpan, aligned_edit_roots, role_span
from texada.semantic.structure import (
    KATEX_VERSION,
    UnsupportedStructure,
    canonical_structure,
    split_fraction_role,
)
from texada.tools.registry import MAX_TEX_LENGTH


class PatchProposal(BaseModel):
    model_config = ConfigDict(
        strict=True, frozen=True, extra="forbid", revalidate_instances="always"
    )

    expected_revision: int = Field(gt=0)
    target_id: str = Field(min_length=1, max_length=128)
    operation: Literal["replace_subtree"]
    replacement_latex: str = Field(min_length=1, max_length=MAX_TEX_LENGTH)

    @field_validator("replacement_latex", "target_id")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("empty field")
        value.encode("utf-8")
        return value


@dataclass(frozen=True)
class EditGrant:
    edit_id: str
    state_id: str
    parent_revision: int
    source_hash: str
    target_id: str
    allowed_operation: str


@dataclass(frozen=True)
class PatchCandidate:
    edit_id: str
    target_id: str
    parent_revision: int
    source_hash: str
    candidate_hash: str
    latex: str
    before_fragment: str
    after_fragment: str


@dataclass(frozen=True)
class PatchVerification:
    ok: bool
    stop_reason: str | None
    checks: Mapping[str, bool]
    parser: str
    role_path: str
    changes: tuple[str, ...] = ()


@dataclass(frozen=True)
class PatchResult:
    status: Literal["verified", "unchanged", "rejected", "unsupported"]
    stop_reason: str | None = None
    candidate: PatchCandidate | None = None
    verification: PatchVerification | None = None


def _splice(source: str, span: SourceSpan, replacement: str) -> str:
    return source[: span.start] + replacement + source[span.end :]


def _target_error(
    snapshot: FormulaSnapshot,
    anchor: SemanticAnchor,
    proposal: PatchProposal,
) -> str | None:
    if not isinstance(anchor, SemanticAnchor) or proposal.target_id != anchor.anchor_id:
        return "target_not_authorized"
    if proposal.expected_revision != snapshot.revision:
        return "stale_revision"
    return resolve_anchor(snapshot, anchor).stop_reason


def _replacement_tree(
    snapshot: FormulaSnapshot,
    anchor: SemanticAnchor,
    replacement: str,
) -> list[dict] | None:
    span = anchor.editable_span
    if len(snapshot.latex) - (span.end - span.start) + len(replacement) > MAX_TEX_LENGTH:
        return None
    try:
        tree, _ = canonical_structure(replacement)
        return tree or None
    except UnsupportedStructure:
        return None


def _replaced_another_target(
    snapshot: FormulaSnapshot,
    anchor: SemanticAnchor,
    replacement: str,
    candidate: str,
) -> bool:
    """Recognize an exact replacement elsewhere, independently of the applier."""
    source = snapshot.latex
    for other in enumerate_edit_targets(snapshot).anchors:
        if other == anchor or other.expected_source == replacement:
            continue
        span = other.editable_span
        if candidate == source[: span.start] + replacement + source[span.end :]:
            return True
    return False


def verify_patch_candidate(
    snapshot: FormulaSnapshot,
    anchor: SemanticAnchor,
    proposal: PatchProposal,
    candidate_latex: str,
) -> PatchVerification:
    """Validate even an externally supplied candidate. Never trust the splice."""
    checks = {"edit_target": False}
    parser = ""
    changes = ()

    def verdict(reason: str | None) -> PatchVerification:
        return PatchVerification(
            not reason,
            reason,
            MappingProxyType(checks),
            parser,
            anchor.role_path if checks["edit_target"] else "",
            changes,
        )

    try:
        proposal = PatchProposal.model_validate(proposal)
    except ValidationError:
        return verdict("invalid_patch_schema")
    if reason := _target_error(snapshot, anchor, proposal):
        return verdict(reason)
    checks["edit_target"] = True
    replacement = proposal.replacement_latex
    payload = _replacement_tree(snapshot, anchor, replacement)
    if not payload:
        return verdict("invalid_replacement")
    if not isinstance(candidate_latex, str) or len(candidate_latex) > MAX_TEX_LENGTH:
        return verdict("invalid_candidate")

    index, role = anchor.root_index, anchor.role
    span = anchor.editable_span
    try:
        candidate_latex.encode("utf-8")
    except UnicodeEncodeError:
        return verdict("invalid_candidate")
    checks["source_preservation"] = False
    checks["edit_payload"] = checks["structure_preservation"] = False
    try:
        before, parser = canonical_structure(snapshot.latex)
        _, outside = split_fraction_role(before, index, role)
        raw, after = aligned_edit_roots(candidate_latex)
        actual, new_outside = split_fraction_role(after, index, role)
        checks["structure_preservation"] = outside == new_outside
        # Compare at the *reparsed* role boundaries. A duplicated fraction
        # can preserve both startswith(prefix) and endswith(suffix).
        arg = role_span(candidate_latex, raw[index], role)
        checks["source_preservation"] = (
            candidate_latex[: arg.start + 1].encode() == snapshot.latex[: span.start].encode()
            and candidate_latex[arg.end - 1 :].encode() == snapshot.latex[span.end :].encode()
        )
        checks["edit_payload"] = (
            candidate_latex[arg.start : arg.end] == "{" + replacement + "}" and actual == payload
        )
    except UnsupportedStructure as exc:
        if str(exc) in {"missing_fraction", "ambiguous_structure_mapping"}:
            return verdict("outside_structure_changed")
        return verdict("unreliable_parser")
    except ValueError:
        return verdict("span_unavailable")

    # Stable diagnostic priority when e.g. changing a sibling also changes bytes.
    if (
        not checks["source_preservation"]
        and not checks["edit_payload"]
        and _replaced_another_target(snapshot, anchor, replacement, candidate_latex)
    ):
        return verdict("target_not_authorized")
    if not checks["structure_preservation"]:
        return verdict("outside_structure_changed")
    if not checks["source_preservation"]:
        return verdict("outside_source_changed")
    if not checks["edit_payload"]:
        return verdict("payload_mismatch")

    checks["diff"] = False
    try:
        diff = SemanticDiffer().diff(snapshot.latex, candidate_latex)
    except SemanticDepthError:
        return verdict("diff_degraded")
    if diff.degraded:
        return verdict("diff_degraded")
    if any(
        not doc or doc.parser_backend != f"katex-{KATEX_VERSION}-v8" or doc.diagnostics
        for doc in (diff.before, diff.after)
    ):
        return verdict("unreliable_parser")
    checks["diff"] = True
    changes = tuple(change.path for change in diff.changes)
    return verdict(None)


def apply_patch(
    snapshot: FormulaSnapshot,
    anchor: SemanticAnchor,
    grant: EditGrant,
    proposal: PatchProposal,
) -> PatchResult:
    """Apply an authorized replacement in isolation. No commit or tool calls."""
    try:
        proposal = PatchProposal.model_validate(proposal)
    except ValidationError:
        return PatchResult("rejected", "invalid_patch_schema")
    if (
        not isinstance(grant, EditGrant)
        or not isinstance(grant.edit_id, str)
        or not grant.edit_id.strip()
        or grant.state_id != snapshot.state_id
        or type(grant.parent_revision) is not int
        or grant.parent_revision != snapshot.revision
        or grant.source_hash != snapshot.source_hash
        or grant.target_id != proposal.target_id
        or grant.allowed_operation != proposal.operation
    ):
        return PatchResult("rejected", "target_not_authorized")
    if reason := _target_error(snapshot, anchor, proposal):
        if reason in {
            "unsupported_argument_form",
            "unsupported_target",
            "structure_unsupported",
            "unreliable_parser",
            "span_unavailable",
            "ambiguous_structure_mapping",
        }:
            return PatchResult("unsupported", reason)
        return PatchResult("rejected", reason)
    replacement = proposal.replacement_latex
    if not _replacement_tree(snapshot, anchor, replacement):
        return PatchResult("rejected", "invalid_replacement")
    if anchor.expected_source == replacement:
        return PatchResult("unchanged")

    latex = _splice(snapshot.latex, anchor.editable_span, replacement)
    verification = verify_patch_candidate(snapshot, anchor, proposal, latex)
    if not verification.ok:
        return PatchResult("rejected", verification.stop_reason, verification=verification)
    candidate = PatchCandidate(
        grant.edit_id,
        anchor.anchor_id,
        snapshot.revision,
        snapshot.source_hash,
        source_digest(latex),
        latex,
        anchor.expected_source,
        replacement,
    )
    return PatchResult("verified", candidate=candidate, verification=verification)
