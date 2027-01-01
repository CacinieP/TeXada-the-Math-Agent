"""Read-only, revision-bound addresses for explicit top-level fraction arguments."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass

from texada.semantic.spans import SourceSpan, aligned_edit_roots, role_span
from texada.semantic.structure import UnsupportedStructure, canonical_structure


def source_digest(source: str) -> str:
    return hashlib.sha256(source.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class FormulaSnapshot:
    state_id: str
    revision: int
    latex: str
    source_hash: str

    @classmethod
    def create(cls, state_id: str, revision: int, latex: str) -> FormulaSnapshot:
        return cls(state_id, revision, latex, source_digest(latex))


@dataclass(frozen=True)
class SemanticAnchor:
    anchor_id: str
    state_id: str
    revision: int
    source_hash: str
    role_path: str
    role: str
    occurrence: int
    argument_span: SourceSpan
    editable_span: SourceSpan
    expected_source: str
    subtree_hash: str

    @property
    def root_index(self) -> int:
        return int(self.role_path[5 : self.role_path.index("]")])


@dataclass(frozen=True)
class AnchorIndex:
    anchors: tuple[SemanticAnchor, ...] = ()
    stop_reason: str | None = None

    def select(self, *, occurrence: int, role: str) -> ResolvedTarget:
        """Select a unique top-level argument without falling back to another role."""
        if self.stop_reason:
            return ResolvedTarget(stop_reason=self.stop_reason)
        if (
            type(occurrence) is not int
            or occurrence < 1
            or role not in ("numerator", "denominator")
        ):
            return ResolvedTarget(stop_reason="target_resolution_failed")
        matches = [a for a in self.anchors if a.occurrence == occurrence and a.role == role]
        if len(matches) != 1:
            return ResolvedTarget(stop_reason="target_resolution_failed")
        return ResolvedTarget(matches[0])


@dataclass(frozen=True)
class ResolvedTarget:
    anchor: SemanticAnchor | None = None
    stop_reason: str | None = None


def _fraction_spans(
    source: str,
    raw: dict,
    previous_end: int,
) -> tuple[SourceSpan, SourceSpan]:
    if raw["type"] != "genfrac":
        # A styling macro such as dfrac or a transparent wrapper was flattened.
        if raw["type"] == "styling":
            raise ValueError("unsupported_argument_form")
        raise ValueError("ambiguous_structure_mapping")
    if (
        raw["hasBarLine"] is not True
        or raw.get("leftDelim") is not None
        or raw.get("rightDelim") is not None
    ):
        raise ValueError("unsupported_target")
    if (
        raw.get("continued")
        or raw.get("barSize") is not None
        or any(raw[k]["type"] != "ordgroup" for k in ("numer", "denom"))
    ):
        raise ValueError("unsupported_argument_form")
    numer = role_span(source, raw, "numerator")
    denom = role_span(source, raw, "denominator")
    if numer.start < previous_end or denom.start < numer.end:
        raise ValueError("span_unavailable")
    # genfrac itself has no loc. Only accept the literal command immediately
    # before its arguments and whitespace between them.
    if not source[previous_end : numer.start].rstrip().endswith(r"\frac") or (
        source[numer.end : denom.start].strip()
    ):
        raise ValueError("unsupported_argument_form")
    for span in (numer, denom):
        if source[span.start] != "{" or source[span.end - 1] != "}" or span.end - span.start < 3:
            raise ValueError("unsupported_argument_form")
    return numer, denom


def _enumerate(snapshot: FormulaSnapshot) -> tuple[SemanticAnchor, ...]:
    source = snapshot.latex
    raw, roots = aligned_edit_roots(source)
    anchors = []
    occurrence = previous_end = 0
    for index, root in enumerate(roots):
        if root["kind"] != "fraction":
            continue
        occurrence += 1
        spans = _fraction_spans(source, raw[index], previous_end)
        previous_end = spans[1].end
        for span, arg in zip(spans, root["children"], strict=True):
            role = arg["role"]
            path = f"root[{index}].{role}"
            editable = SourceSpan(span.start + 1, span.end - 1)
            fragment = source[editable.start : editable.end]
            tree, _ = canonical_structure(fragment)
            if tree != arg["children"]:
                raise ValueError("ambiguous_structure_mapping")
            key = (snapshot.state_id, snapshot.revision, snapshot.source_hash, path)
            anchors.append(
                SemanticAnchor(
                    source_digest(json.dumps(key)),
                    snapshot.state_id,
                    snapshot.revision,
                    snapshot.source_hash,
                    path,
                    role,
                    occurrence,
                    span,
                    editable,
                    fragment,
                    source_digest(json.dumps(tree, sort_keys=True)),
                )
            )
    return tuple(anchors)


def enumerate_edit_targets(snapshot: FormulaSnapshot) -> AnchorIndex:
    if not isinstance(snapshot.state_id, str) or not snapshot.state_id.strip():
        return AnchorIndex(stop_reason="source_state_mismatch")
    if type(snapshot.revision) is not int or snapshot.revision < 1:
        return AnchorIndex(stop_reason="stale_revision")
    if source_digest(snapshot.latex) != snapshot.source_hash:
        return AnchorIndex(stop_reason="source_hash_mismatch")
    try:
        anchors = _enumerate(snapshot)
    except UnsupportedStructure as exc:
        reason = str(exc)
        if reason.startswith("unsupported_katex_type:"):
            reason = "structure_unsupported"
        elif reason != "ambiguous_structure_mapping":
            reason = "unreliable_parser"
        return AnchorIndex(stop_reason=reason)
    except ValueError as exc:
        return AnchorIndex(stop_reason=str(exc))
    if not anchors:
        return AnchorIndex(stop_reason="unsupported_argument_form")
    return AnchorIndex(anchors)


def resolve_anchor(snapshot: FormulaSnapshot, anchor: SemanticAnchor) -> ResolvedTarget:
    """Reparse and compare the entire address, including both spans and old text."""
    if not isinstance(anchor, SemanticAnchor):
        return ResolvedTarget(stop_reason="anchor_mismatch")
    if anchor.state_id != snapshot.state_id:
        return ResolvedTarget(stop_reason="source_state_mismatch")
    if type(anchor.revision) is not int or anchor.revision != snapshot.revision:
        return ResolvedTarget(stop_reason="stale_revision")
    if anchor.source_hash != snapshot.source_hash:
        return ResolvedTarget(stop_reason="source_hash_mismatch")
    targets = enumerate_edit_targets(snapshot)
    if targets.stop_reason:
        return ResolvedTarget(stop_reason=targets.stop_reason)
    if type(anchor.occurrence) is int and anchor in targets.anchors:
        return ResolvedTarget(anchor)
    return ResolvedTarget(stop_reason="anchor_mismatch")
