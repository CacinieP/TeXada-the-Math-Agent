"""Trusted host setup shared by offline edit tests."""

from texada.runtime import issue_edit_grant
from texada.semantic.anchors import enumerate_edit_targets
from texada.semantic.katex import shared_katex_parser
from texada.semantic.patch import PatchProposal
from texada.tools import ToolObservation

SOURCE = r"\frac{x}{y} + \frac{x}{y}"


def request_edit(state, replacement="x+2", index=2, **kwargs):
    anchor = enumerate_edit_targets(state.snapshot()).anchors[index]
    grant = issue_edit_grant(state, anchor, **kwargs)
    return grant, PatchProposal(
        expected_revision=state.revision,
        target_id=anchor.anchor_id,
        operation="replace_subtree",
        replacement_latex=replacement,
    )


class LocalTools:
    async def execute(self, name, arguments):
        if name == "render_math":
            assert arguments["mode"] == "katex"
            result = shared_katex_parser().render(arguments["latex"])
            return ToolObservation(name, result.ok, {**arguments, "katex_html": result.html})
        return ToolObservation(name, True, {"latex": arguments["latex"], "valid": True})
