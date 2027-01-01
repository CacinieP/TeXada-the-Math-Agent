"""Exact half-open Python source spans for direct KaTeX roles."""

from __future__ import annotations

from dataclasses import dataclass

from texada.semantic.structure import (
    UnsupportedStructure,
    _sequence,
    parse_structure,
)


@dataclass(frozen=True)
class SourceSpan:
    start: int
    end: int

    def __post_init__(self) -> None:
        if (
            type(self.start) is not int
            or type(self.end) is not int
            or not 0 <= self.start < self.end
        ):
            raise ValueError("span_unavailable")


def utf16_to_codepoint(source: str, offset: int) -> int:
    encoded = source.encode("utf-16-le")
    if type(offset) is not int or not 0 <= offset <= len(encoded) // 2:
        raise ValueError("span_unavailable")
    try:
        return len(encoded[: 2 * offset].decode("utf-16-le"))
    except UnicodeDecodeError as exc:  # Between surrogate halves.
        raise ValueError("span_unavailable") from exc


def codepoint_to_utf16(source: str, offset: int) -> int:
    if type(offset) is not int or not 0 <= offset <= len(source):
        raise ValueError("span_unavailable")
    return len(source[:offset].encode("utf-16-le")) // 2


def aligned_roots(source: str) -> tuple[list[dict], list[dict], str]:
    """A canonical root index must still address the very same raw node."""
    raw, roots, parser = parse_structure(source)
    if len(raw) != len(roots) or any(
        _sequence([node]) != [root] for node, root in zip(raw, roots, strict=True)
    ):
        raise UnsupportedStructure("ambiguous_structure_mapping")
    return raw, roots, parser


def aligned_edit_roots(source: str) -> tuple[dict[int, dict], list[dict]]:
    """Map only direct nodes to canonical indexes, skipping grouped context.

    Ordinary parentheses form one canonical root from multiple raw tokens.
    Check that entire group as a unit, but never expose its members as targets.
    Review highlights still require the stricter one-to-one aligned_roots.
    """
    raw, roots, _ = parse_structure(source)
    direct = {}
    start = index = depth = 0
    for end, node in enumerate(raw, 1):
        if node["type"] == "atom" and node.get("family") in ("open", "close"):
            if node["family"] == "open" and node["text"] == "(":
                depth += 1
            elif node["family"] == "close" and node["text"] == ")" and depth:
                depth -= 1
            else:
                raise UnsupportedStructure("ambiguous_structure_mapping")
        if depth:
            continue
        if index >= len(roots) or _sequence(raw[start:end]) != [roots[index]]:
            raise UnsupportedStructure("ambiguous_structure_mapping")
        if end == start + 1:
            direct[index] = node
        start = end
        index += 1
    if depth or index != len(roots):
        raise UnsupportedStructure("ambiguous_structure_mapping")
    return direct, roots


_ROLE_FIELDS = {
    "genfrac": {"numerator": "numer", "denominator": "denom"},
    "supsub": {
        "lower_bound": "sub",
        "upper_bound": "sup",
        "subscript": "sub",
        "superscript": "sup",
        "base": "base",
    },
    "sqrt": {"radicand": "body", "index": "index"},
}


def role_span(source: str, node: dict, role: str) -> SourceSpan:
    """Read a direct argument only. No text search or descendant fallback."""
    key = _ROLE_FIELDS.get(node.get("type"), {}).get(role)
    child = node.get(key) if key else None
    loc = child.get("loc") if isinstance(child, dict) else None
    if not isinstance(loc, dict):
        raise ValueError("span_unavailable")
    return SourceSpan(
        utf16_to_codepoint(source, loc.get("start")),
        utf16_to_codepoint(source, loc.get("end")),
    )
