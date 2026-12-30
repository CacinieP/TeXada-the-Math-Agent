"""Races, late results and failed tool calls never publish a partial edit."""

import asyncio

import pytest
from edit_support import SOURCE, LocalTools, request_edit

from texada.agent.mutation_scope import MutationScopeGuard
from texada.runtime import FormulaState, execute_edit
from texada.tools import ToolObservation


class DelayedTools(LocalTools):
    def __init__(self, pause):
        self.pause = pause
        self.started, self.resume = asyncio.Event(), asyncio.Event()

    async def execute(self, name, arguments):
        if name == self.pause:
            self.started.set()
            await self.resume.wait()
        return await super().execute(name, arguments)


@pytest.mark.parametrize("stage", ["compile_tex", "render_math"])
@pytest.mark.parametrize("action", ["cancel", "compete", "repeat", "revise", "constraint"])
async def test_interleaved_publication(stage, action):
    state = FormulaState(SOURCE)
    grant, proposal = request_edit(state)
    tools = DelayedTools(stage)
    task = asyncio.create_task(execute_edit(state, grant=grant, proposal=proposal, tools=tools))
    await asyncio.wait_for(tools.started.wait(), timeout=5)
    assert state.revision == 1 and not state.ledger.evidence
    if action == "cancel":
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert state.to_dict() == FormulaState(SOURCE).to_dict()
        assert (
            await execute_edit(
                state,
                grant=grant,
                proposal=proposal,
                tools=LocalTools(),
            )
        ).committed
        return
    if action == "revise":
        state.revise("new", expected_revision=1, origin="planner")
    elif action == "constraint":
        state.add_evidence(revision=1, kind="matrix_constraints", ok=True)
    else:
        g, p = request_edit(state, index=1) if action == "compete" else (grant, proposal)
        first = await execute_edit(state, grant=g, proposal=p, tools=LocalTools())
        assert first.committed
    before = state.to_dict()
    tools.resume.set()
    late = await task
    if action == "repeat":
        assert late == first
    else:
        assert not late.committed
        assert late.stop_reason == (
            "inherited_constraints_unsupported" if action == "constraint" else "stale_revision"
        )
    assert state.to_dict() == before
    assert len(state.ledger.commits) <= 1


@pytest.mark.parametrize("stage", ["compile_tex", "render_math"])
async def test_recheck_current_completion_prefix_before_publication(stage):
    state = FormulaState(r"\frac{1}{y}")
    state.mutation_scope_guard = MutationScopeGuard(task="completion", prefix=r"\frac{")
    grant, proposal = request_edit(state, index=0, replacement="12")
    tools = DelayedTools(stage)
    before = state.to_dict()
    task = asyncio.create_task(execute_edit(state, grant=grant, proposal=proposal, tools=tools))
    await asyncio.wait_for(tools.started.wait(), timeout=5)
    state.mutation_scope_guard = MutationScopeGuard(task="completion", prefix=r"\frac{1")
    tools.resume.set()
    late = await task
    assert late.stop_reason == "out_of_scope" and not late.committed
    assert state.to_dict() == before


@pytest.mark.parametrize("tool", ["compile_tex", "render_math"])
@pytest.mark.parametrize(
    "fault,reason",
    [
        ("formula", "tool_latex_mismatch"),
        ("timeout", "tool_timeout"),
        ("exception", "tool_exception"),
        ("failure", None),
        ("fallback", "unreliable_parser"),
        ("malformed", "invalid_tool_result"),
    ],
)
async def test_failed_attempt_preserves_committed_parent_and_can_retry(tool, fault, reason):
    state = FormulaState(SOURCE)
    state.add_evidence(revision=1, kind="compile_tex", ok=True, output={"valid": True})
    state.add_evidence(revision=1, kind="render_math", ok=True)
    state.commit(expected_revision=1)
    grant, proposal = request_edit(state)
    before = state.to_dict()

    class Faulty(LocalTools):
        async def execute(self, name, arguments):
            if name == tool:
                if fault == "timeout":
                    raise TimeoutError
                if fault == "exception":
                    raise RuntimeError("test")
                if fault == "malformed":
                    return None
                if fault == "failure":
                    return ToolObservation(name, False)
                if fault == "fallback":
                    return ToolObservation(
                        name, True, {**arguments, "valid": True, "degraded": True}
                    )
                return ToolObservation(name, True, {"latex": SOURCE, "valid": True})
            return await super().execute(name, arguments)

    result = await execute_edit(state, grant=grant, proposal=proposal, tools=Faulty())
    assert not result.committed and result.stop_reason == (reason or f"{tool}_failed")
    assert state.to_dict() == before and state.committed
    retried = await execute_edit(state, grant=grant, proposal=proposal, tools=LocalTools())
    assert retried.committed and len(state.ledger.commits) == 2


async def test_successful_tool_transport_with_invalid_compile_is_rejected():
    class Invalid(LocalTools):
        async def execute(self, name, arguments):
            assert name == "compile_tex"
            return ToolObservation(name, True, {**arguments, "valid": False})

    state = FormulaState(SOURCE)
    grant, proposal = request_edit(state)
    result = await execute_edit(state, grant=grant, proposal=proposal, tools=Invalid())
    assert result.stop_reason == "invalid_compile"
    assert state.to_dict() == FormulaState(SOURCE).to_dict()
