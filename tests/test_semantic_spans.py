"""Offsets are Python code points internally, JavaScript UTF-16 in review DTOs."""

import pytest

from texada.semantic.spans import SourceSpan, codepoint_to_utf16, utf16_to_codepoint
from texada.store.pending_review import _position


def test_both_ends_and_non_bmp_boundaries_roundtrip():
    source = "𝒙+𝒚"
    for codepoint, utf16 in enumerate([0, 2, 3, 5]):
        assert codepoint_to_utf16(source, codepoint) == utf16
        assert utf16_to_codepoint(source, utf16) == codepoint


@pytest.mark.parametrize("offset", [-1, 1, 4, 6, True, 0.0, None])
def test_invalid_utf16_boundaries_never_round(offset):
    with pytest.raises(ValueError, match="span_unavailable"):
        utf16_to_codepoint("𝒙+𝒚", offset)


@pytest.mark.parametrize("offset", [-1, 4, False, 0.0, None])
def test_invalid_codepoints_never_clamp(offset):
    with pytest.raises(ValueError, match="span_unavailable"):
        codepoint_to_utf16("𝒙+𝒚", offset)


@pytest.mark.parametrize("bounds", [(-1, 2), (3, 3), (2, 1), (False, 1)])
def test_invalid_span(bounds):
    with pytest.raises(ValueError, match="span_unavailable"):
        SourceSpan(*bounds)


def test_pending_review_highlights_keep_utf16_units():
    assert _position(r"𝒙+\frac{𝒚}{b}", "root[2].numerator[0].value") == {
        "status": "available",
        "source": "parent_latex",
        "offset_units": "utf16",
        "start": 8,
        "end": 12,
    }
