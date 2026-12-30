"""One authorized fraction edit, with isolated observations until publication."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import asdict, dataclass
from html import escape
from time import perf_counter
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from pydantic import ValidationError

from texada.agent.mutation_scope import (
    MutationScopeGuard,
    MutationVerdict,
    preserves_completion_prefix,
)
from texada.runtime.formula import CommitBarrierError, FormulaState
from texada.semantic.anchors import FormulaSnapshot, SemanticAnchor, resolve_anchor, source_digest
from texada.semantic.patch import (
    EditGrant,
    PatchProposal,
    apply_patch,
    verify_patch_candidate,
)
from texada.semantic.structure import KATEX_VERSION
from texada.tools import ToolObservation

if TYPE_CHECKING:
    from texada.tools import ToolRouter

REQUIRED_EVIDENCE = (
    "edit_target",
    "edit_authorization",
    "edit_payload",
    "source_preservation",
    "structure_preservation",
    "mutation_scope",
    "compile_tex",
    "render_math",
)


@dataclass(frozen=True)
class EditBinding:
    edit_id: str
    state_id: str
    parent_revision: int
    source_hash: str
    target_id: str
    operation: str
    payload_hash: str
    candidate_revision: int
    candidate_hash: str


@dataclass(frozen=True)
class EditEvidence:
    kind: str
    binding: EditBinding
    ok: bool
    output: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {**deepcopy(self.output), "binding": asdict(self.binding)}


@dataclass(frozen=True)
class EditResult:
    edit_id: str
    status: str
    source_revision: int | None
    candidate_revision: int | None
    committed: bool
    latex: str
    stop_reason: str | None
    checks: tuple[str, ...]
    trace: tuple[tuple[str, float], ...]


@dataclass
class _EditSession:
    grant: EditGrant
    anchor: SemanticAnchor
    proposal: PatchProposal | None = None
    result: EditResult | None = None
    # Exists only during the synchronous handoff to the commit barrier.
    pending: tuple[EditEvidence, ...] = ()


def issue_edit_grant(
    state: FormulaState,
    anchor: SemanticAnchor,
    *,
    edit_id: str | None = None,
) -> EditGrant:
    """Trusted host entry point. Never deserialize grants from model arguments."""
    with state.ledger._lock:
        snapshot = state.snapshot()
        resolved = resolve_anchor(snapshot, anchor)
        if resolved.stop_reason:
            raise CommitBarrierError(resolved.stop_reason)
        if edit_id is None:
            edit_id = uuid4().hex
        if not isinstance(edit_id, str) or not edit_id.strip():
            raise CommitBarrierError("invalid_edit_id")
        previous = state._edits.get(edit_id)
        if previous:
            if previous.anchor != anchor:
                raise CommitBarrierError("edit_id_conflict")
            return previous.grant
        grant = EditGrant(
            edit_id,
            snapshot.state_id,
            snapshot.revision,
            snapshot.source_hash,
            anchor.anchor_id,
            "replace_subtree",
        )
        state._edits[edit_id] = _EditSession(grant, anchor)
        return grant


def _completion_prefix(state: FormulaState) -> str:
    guard = getattr(state, "mutation_scope_guard", None)
    return guard.prefix if guard is not None and guard.task == "completion" else ""


def _parent_blocker(state: FormulaState) -> str | None:
    if state.ledger.has_unverified_edit():
        return "unverified_parent_edit"
    if MutationScopeGuard.commit_blockers(state):
        return "prior_scope_violation"
    if getattr(state, "review_required", False) and not state.committed:
        return "review_required"
    if any(
        getattr(state, key, None)
        for key in (
            "matrix_spec",
            "matrix_requested",
            "transcription_spec",
            "transcription_requested",
            "context_constraint_guard",
        )
    ) or any(
        item.kind in {"matrix_constraints", "transcription_constraints"}
        for item in state.ledger.evidence
    ):
        return "inherited_constraints_unsupported"
    return None


def _bind(
    snapshot: FormulaSnapshot,
    grant: EditGrant,
    proposal: PatchProposal,
    candidate: str,
) -> EditBinding:
    return EditBinding(
        grant.edit_id,
        snapshot.state_id,
        snapshot.revision,
        snapshot.source_hash,
        grant.target_id,
        proposal.operation,
        source_digest(proposal.replacement_latex),
        snapshot.revision + 1,
        source_digest(candidate),
    )


def verify_publication(
    state: FormulaState,
    expected_revision: int,
    binding: EditBinding,
    candidate: str,
    evidence: tuple[EditEvidence, ...],
) -> None:
    """Fail closed even for direct callers. Called under the ledger lock."""
    if state.revision != expected_revision or expected_revision != binding.parent_revision:
        raise CommitBarrierError("stale_revision")
    session = state._edits.get(binding.edit_id)
    if session is None or session.proposal is None or not session.pending:
        raise CommitBarrierError("target_not_authorized")
    snapshot = state.snapshot()
    if binding != _bind(snapshot, session.grant, session.proposal, candidate):
        raise CommitBarrierError("evidence_binding_mismatch")
    if reason := _parent_blocker(state):
        raise CommitBarrierError(reason)
    if not preserves_completion_prefix(_completion_prefix(state), candidate):
        raise CommitBarrierError("out_of_scope")
    if tuple(item.kind for item in evidence) != REQUIRED_EVIDENCE:
        raise CommitBarrierError("missing_edit_evidence")
    for item in evidence:
        if item.binding != binding:
            raise CommitBarrierError("evidence_binding_mismatch")
        if item.ok is not True or item.output.get("degraded"):
            raise CommitBarrierError("failed_edit_evidence")
        if item.kind in {"compile_tex", "render_math"}:
            _verify_tool_output(item.kind, item.output, candidate)
    # Results must be exactly those observed by this in-process operation.
    if evidence != session.pending:
        raise CommitBarrierError("evidence_binding_mismatch")


def _verify_tool_output(name: str, output: dict[str, Any], latex: str) -> None:
    if output.get("latex") != latex:
        raise CommitBarrierError("tool_latex_mismatch")
    if name == "compile_tex" and output.get("valid") is not True:
        raise CommitBarrierError("invalid_compile")
    doc = output.get("semantic_document")
    if output.get("degraded") or (
        doc is not None
        and (
            not isinstance(doc, dict)
            or doc.get("parser_backend") != f"katex-{KATEX_VERSION}-v8"
            or doc.get("latex") != latex
            or doc.get("diagnostics")
        )
    ):
        raise CommitBarrierError("unreliable_parser")
    if name == "render_math":
        # The pinned renderer emits both the visual layer and a MathML source
        # annotation. A fallback or a render borrowed from another formula fails.
        html = output.get("katex_html")
        annotation = f'<annotation encoding="application/x-tex">{escape(latex)}</annotation>'
        if (
            output.get("mode") != "katex"
            or not isinstance(html, str)
            or not html.startswith('<span class="katex">')
            or '<span class="katex-html"' not in html
            or annotation not in html
            or "data-render-fallback=" in html.replace(annotation, "", 1)
        ):
            raise CommitBarrierError("render_degraded")


async def _observe(
    tools: ToolRouter,
    name: str,
    binding: EditBinding,
    latex: str,
) -> EditEvidence:
    """Bind before dispatch. A late result never consults the live state."""
    try:
        arguments = {"latex": latex}
        if name == "render_math":
            arguments["mode"] = "katex"
        obs = await tools.execute(name, arguments)
    except TimeoutError as exc:
        raise CommitBarrierError("tool_timeout") from exc
    except Exception as exc:
        raise CommitBarrierError("tool_exception") from exc
    if not isinstance(obs, ToolObservation) or not isinstance(obs.output, dict):
        raise CommitBarrierError("invalid_tool_result")
    if obs.name != name or obs.ok is not True:
        reason = "tool_timeout" if "timed out" in str(obs.error) else f"{name}_failed"
        raise CommitBarrierError(reason)
    _verify_tool_output(name, obs.output, latex)
    return EditEvidence(name, binding, True, deepcopy(obs.output))


async def execute_edit(
    state: FormulaState,
    *,
    grant: EditGrant,
    proposal: PatchProposal,
    tools: ToolRouter,
) -> EditResult:
    """Stage one proposal. Failures leave the authoritative ledger untouched."""
    start = perf_counter()
    trace = []
    proofs: list[EditEvidence] = []
    parent = state.ledger.current
    edit_id = grant.edit_id if isinstance(grant, EditGrant) else ""

    def mark(stage: str) -> None:
        nonlocal start
        now = perf_counter()
        trace.append((stage, (now - start) * 1000))
        start = now

    def result(status: str, reason: str | None = None, latex: str | None = None) -> EditResult:
        applied = status == "applied"
        return EditResult(
            edit_id,
            status,
            parent.number if parent else None,
            parent.number + 1 if parent and applied else None,
            applied,
            latex if latex is not None else (parent.latex if parent else ""),
            reason,
            tuple(item.kind for item in proofs if item.ok),
            tuple(trace),
        )

    with state.ledger._lock:
        session = state._edits.get(edit_id)
        if session is None or grant is not session.grant:
            return result("rejected", "target_not_authorized")
        if not isinstance(proposal, PatchProposal):
            return result("rejected", "invalid_patch_schema")
        try:
            proposal = PatchProposal.model_validate(proposal)
        except ValidationError:
            return result("rejected", "invalid_patch_schema")
        if session.proposal is not None and session.proposal != proposal:
            return result("rejected", "edit_id_conflict")
        if session.result is not None:
            return session.result
        if proposal.target_id != grant.target_id or proposal.operation != grant.allowed_operation:
            return result("rejected", "target_not_authorized")
        snapshot = state.snapshot()
        if snapshot.revision != grant.parent_revision or state.ledger.current != parent:
            return result("rejected", "stale_revision")
        if reason := _parent_blocker(state):
            return result("unsupported" if reason.endswith("_unsupported") else "rejected", reason)
        session.proposal = proposal
        anchor = session.anchor
        prefix = _completion_prefix(state)
    mark("authorization")
    patch = apply_patch(snapshot, anchor, grant, proposal)
    mark("patch")
    if patch.status == "unchanged":
        with state.ledger._lock:
            if state.ledger.current != parent:
                return result("rejected", "stale_revision")
            session.result = result("unchanged")
            return session.result
    if patch.status != "verified":
        return result(patch.status, patch.stop_reason)
    candidate, validation = patch.candidate, patch.verification
    if not candidate or not validation or not validation.ok or not validation.checks.get("diff"):
        return result("rejected", "unverified_candidate")
    latex = candidate.latex
    binding = _bind(snapshot, grant, proposal, latex)
    # Check the handoff independently. Another valid candidate from the
    # same revision must never inherit these checks or the requested payload.
    if (
        candidate.edit_id != grant.edit_id
        or candidate.target_id != grant.target_id
        or candidate.source_hash != snapshot.source_hash
        or candidate.parent_revision != snapshot.revision
        or candidate.candidate_hash != binding.candidate_hash
        or candidate.before_fragment != anchor.expected_source
        or candidate.after_fragment != proposal.replacement_latex
    ):
        return result("rejected", "evidence_binding_mismatch")
    verified = verify_patch_candidate(snapshot, anchor, proposal, latex)
    mark("verify")
    if not verified.ok or verified != validation:
        return result("rejected", verified.stop_reason or "evidence_binding_mismatch")
    for kind in REQUIRED_EVIDENCE[:5]:
        passed = kind == "edit_authorization" or validation.checks.get(kind) is True
        if not passed:
            return result("rejected", "failed_edit_evidence")
        proofs.append(
            EditEvidence(
                kind,
                binding,
                True,
                {
                    "role_path": anchor.role_path,
                    "parser": validation.parser,
                },
            )
        )
    scope = MutationScopeGuard(
        task="semantic_edit", edit_role=anchor.role_path, prefix=prefix
    ).assess(
        snapshot.latex,
        latex,
        origin="semantic_edit",
        parent_revision=snapshot.revision,
        child_revision=binding.candidate_revision,
    )
    mark("mutation_scope")
    if scope.verdict != MutationVerdict.ALLOWED:
        return result("rejected", "out_of_scope")
    proofs.append(EditEvidence("mutation_scope", binding, True, scope.to_dict()))
    try:
        for name in ("compile_tex", "render_math"):
            proofs.append(await _observe(tools, name, binding, latex))
            mark(name)
        with state.ledger._lock:
            # Two identical attempts may finish in either order.
            if session.result is not None:
                return session.result
            session.pending = tuple(deepcopy(proofs))
            try:
                state.publish_verified_edit(
                    expected_revision=snapshot.revision,
                    binding=binding,
                    candidate_latex=latex,
                    evidence=tuple(proofs),
                )
            finally:
                session.pending = ()
            mark("publish")
            session.result = result("applied", latex=latex)
            return session.result
    except CommitBarrierError as exc:
        reason = str(exc)
        mark("rejected")
        return result("unsupported" if reason.endswith("_unsupported") else "rejected", reason)
