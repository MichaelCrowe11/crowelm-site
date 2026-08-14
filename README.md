# crowelm-site

Marketing site for CroweLM Endpoints — [crowelm.crowelogic.com](https://crowelm.crowelogic.com).

A single static page. `index.html` is self-contained (inline CSS, no build step); `brand/` and
`fonts/` hold the assets it references. Served by GitHub Pages straight from the repository root —
there is no build config — with the custom domain set in `CNAME`.

## Docs

- [CroweLM Platform Specification v1.0](docs/crowelm-platform-spec.md) — architecture, data model,
  and migration plan for moving CroweLM off the white-labeled Open WebUI deployment onto a
  Crowe Logic owned platform. Draft for engineering handoff; the platform itself is not built in
  this repository.
