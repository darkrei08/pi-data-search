# Document route benchmark: AnyDoc vs MinerU (PDS-10, #21)

Date: 2026-12-13. Host: local workstation (no GPU). Converters:
`firecrawl-anydoc` 0.2.5 (pip wheel), `mineru` 4.0.10 (pip).

## Shared fixtures (generated locally, same inputs to both)

- `table.pdf` (1779 B): born-digital PDF, heading + 2×3 table (Name/Score:
  alpha/10, beta/20) + paragraph, via reportlab.
- `scanned.pdf`: image-only PDF (PNG with text "Scanned invoice total 42"
  embedded, no text layer) via PIL + reportlab.

## Results

| Fixture | AnyDoc 0.2.5 | MinerU 4.0.10 `--tier flash` |
|---|---|---|
| table.pdf (born-digital) | 0.01 s; heading + markdown table with all 4 cells, pipes intact | table preserved (`| Name | Score |…`), heading bolded (no `#`); wall time dominated by local server round-trip |
| scanned.pdf (image-only) | `NeedsOcrError: page 1 of 1 needs OCR` (typed refusal, no evidence emitted) | OCR text extracted verbatim: `Scanned invoice total 42` |

MinerU full tiers (`basic|standard|advanced`): NOT RUN. Local parse requires
`mineru server start` plus a local parse-server/engine
(`Error: No basic, standard, or advanced engine available`); `--remote` is the
hosted service (account/quota coupling). `--tier flash` is documented by the CLI
itself as "text-only preview" and was used as the comparable local tier.

## Decision

- **Born-digital parity**: both converters preserve tables/headings as markdown.
  AnyDoc is local, zero-service, ~10 ms on the fixture. No measurable MinerU
  advantage to justify a default document route.
- **Scanned/image-only gap (real)**: MinerU flash OCRs; AnyDoc refuses with a
  typed `NeedsOcrError`. The refusal is the safer contract behaviour today
  (no low-confidence evidence), but scanned-document support is a genuine
  capability gap. The fixture is a single clean line — far too easy to
  generalize OCR accuracy from.
- **Verdict: REJECT MinerU as the default document route now; REFERENCE for an
  explicit OCR route.** Re-open only with: harder scanned fixtures (multi-line,
  skewed, scanned tables), measured character accuracy, and a local-engine
  setup that does not depend on the hosted parse service.
- **Current helper behaviour (AC)**: known binary document URLs are not
  escalated to browser providers (pinned by test
  `known binary document URL is not escalated to browser providers after HTTP failure`);
  unsupported binaries fail with typed codes, never silent browser escalation.
  AnyDoc's `NeedsOcrError`/`UnsupportedError` taxonomy maps directly onto the
  `NEEDS_OCR`/`UNSUPPORTED_FORMAT` semantics asked for in #21 if a document
  route is adopted later.

## Acceptance check (#21)

- Same corpus through both converters: YES (2 fixtures × 2 converters; MinerU full tiers NOT RUN, recorded above).
- Decision ADOPT/ADAPT/REJECT with numbers: REJECT (default route) / REFERENCE (explicit OCR route), numbers in table.
- Unsupported binaries never sent through generic browser escalation: YES (existing pinned test; AnyDoc typed refusal verified live).
