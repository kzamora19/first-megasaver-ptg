# R6 upstream reconciliation — December 1, 2026

Official application source: `migration/github-pages` at `c8374d1347be45ec077066a097e1895bc3c076bd`.
R6 pre-reconciliation head: `790f5a7b0f3cd41d4ae48279ee4a4f052d675749`.

Compared the common-base official delta (44 official commits, 13 changed paths)
against the actual R6 files. Most official feature changes were previously
carried into R6 without the official commit ancestry.

- PTG: retain the official idle/loading/retry search flow and remove the remaining
  obsolete header artwork/banner markup and styles; preserve R6 daily price review,
  visible price timeline, authorization and cancellation checks.
- MegaPost: retain the official popup template chooser, custom/personal/shared
  template library, all-slide application, fast cached slide navigation,
  thumbnail delete/undo, export checks, independent text and WordArt layers,
  self-hosted 30 font choices, verified source price/date controls and associated
  backend source. Restore the three upstream browser assertions that reopen
  the price inspector before examining recovered price styling.
- Preserve R6 local sample editor/recovery, draft preview comparison, adjustable
  image sharpening, 180 ms preview debounce, and R6-specific template namespace
  instead of the production namespace. Font dependencies and template SQL source
  already match official; SQL is not executed as part of this reconciliation.
- Retain all R6 staging configuration, disabled writes/registry flags and
  no-deployment workflows. Do not grant production credentials, change database
  schemas, or publish any build. The official manifest is already identical and
  was not modified. Shared-template backend parity is not yet established in staging.
- Upstream commit ancestry is recorded via a merge commit on the R6 branch only.
  This is a reviewed source integration, not completed release acceptance.
  Browser and protected-editor recovery must pass separately.

Previous R6 recovery validation 46684099816 failed its browser step; do not
interpret a merge or a successful compile as verified runtime acceptance.
