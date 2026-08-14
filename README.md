# crowelm-site

Marketing site for CroweLM Endpoints — [crowelm.crowelogic.com](https://crowelm.crowelogic.com).

A single static page. `index.html` is self-contained (inline CSS, no build step); `brand/` and
`fonts/` hold the assets it references. Served by GitHub Pages straight from the repository root —
there is no build config — with the custom domain set in `CNAME`.

## Contents

`index.html` + `brand/` + `fonts/` — the page above, and nothing else. It is
self-contained, has no build step, and is served straight from the repository
root.

## The product

The CroweLM console and gateway — the chat application this page sells — live in
[MichaelCrowe11/crowelogicwebapp](https://github.com/MichaelCrowe11/crowelogicwebapp)
and deploy to CroweLM.com. They were briefly developed in this repository and
were moved once they had somewhere to belong.

## Docs

- [CroweLM Platform Specification v1.0](docs/crowelm-platform-spec.md) — architecture, data model,
  and migration plan for moving CroweLM off the white-labeled Open WebUI deployment onto a
  Crowe Logic owned platform. Draft for engineering handoff; the platform itself is not built in
  this repository.
