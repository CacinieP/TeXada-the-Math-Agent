# Pillow runtime dependency removal (2027-01-01)

## Evidence and scope

- Advisory: [CVE-2026-137940 / GHSA-rr9w-vmjp-9cg9](https://github.com/python-pillow/Pillow/security/advisories/GHSA-rr9w-vmjp-9cg9) affects Pillow's mode-I `ImageMath` division/modulo operations. TeXada does not use `ImageMath`; this is a dependency audit blocker, not a demonstrated TeXada exploit.
- Previously, the only production Pillow import was `src/texada/store/pending_review.py`, where pending-review source images were format-checked. OCR already uses OpenCV (`src/texada/core/ocr.py`).
- Pending-review image validation now reuses OpenCV, still accepts only PNG/JPEG/WebP/BMP, checks the declared MIME against the actual signature, and rejects data that the decoder cannot load. The original image bytes remain unchanged when retained.
- Tests create small PNG fixtures with OpenCV and cover all four formats, MIME mismatches, corrupt signatures, and the unchanged pending-review / Studio handoff behavior.
- `scripts/generate-app-icons.py` is a macOS developer-only asset-regeneration tool, not called by the runtime or release build. It still needs Pillow independently when run; regenerate only with a patched release (for example `uv run --with 'Pillow>=13.1.0' python scripts/generate-app-icons.py` after that version is published). Checked-in installer icons are unaffected.

## Verification and limitations

- CI's **strict** `pip-audit` command stays unchanged. `uv.lock` no longer contains Pillow, and the audited production/dev/eval resolution has no Pillow dependency.
- This does not validate mathematical semantics or Planner tool choice; acceptance here is limited to dependency security, image decode contracts, OCR/review regressions, and packaging.
- OpenCV decodes pixels rather than performing Pillow's lightweight `verify()`. Compressed-image resource usage and format differences require continued monitoring; retain `PendingReviewStore`'s existing source-byte capacity limits and OpenCV's image-size guard.
- This is a narrowly scoped dependency replacement, not evidence that Pillow 13.0.0 was exploitable through TeXada's original code path.
