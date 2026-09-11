# crowelm-site

One static HTML page that describes CroweLM Endpoints and takes inquiries by email.

## Status

working. `crowelm.crowelogic.com` resolves (CNAME to `michaelcrowe11.github.io`; the `crowelogic.com` nameservers are at Cloudflare) and GitHub Pages serves this repository from it over HTTPS. Checked 2026-09-10: `curl -sI https://crowelm.crowelogic.com` returned `HTTP/2 200` with `server: GitHub.com`, and the served HTML was byte-identical to `index.html` at commit 58de07f. Nothing on the page talks to a backend. Every button is an in-page anchor or a `mailto:` link. There is no checkout, no signup form, and no usage endpoint behind this page.

## Install and first run

There is no build step and no dependency file. Serve the repository root with any static file server.

```
$ python3 -m http.server 8123 --bind 127.0.0.1
$ curl -sI http://127.0.0.1:8123/ | head -3
HTTP/1.0 200 OK
Server: SimpleHTTP/0.6 Python/3.13.14
Date: Fri, 11 Sep 2026 04:38:13 GMT
$ curl -s http://127.0.0.1:8123/ | grep -o "<title>.*</title>"
<title>CroweLM Endpoints | Crowe Logic</title>
```

Run on 2026-09-10 with Python 3.13.14 on macOS. Not run: a browser render, an HTML validator.

## What runs today

- `index.html` (398 lines, inline CSS, no JavaScript): header, hero, five model lanes (Apex, Core, Code, Reason, Flash), a three-step section on pointing an OpenAI-format client at a key, a pricing section, a Crowe Logic Desktop section with a download link, and a contact footer.
- `fonts/`: Fraunces, Inter, and JetBrains Mono as local woff2 files, loaded by `@font-face` rules in `index.html`.
- `brand/crowe-logic-mark.png`: the mark used in the header and as the icon.
- `CNAME`: `crowelm.crowelogic.com`. GitHub Pages builds from branch `main`, path `/`. HTTPS is enforced; the certificate on file expires 2026-10-24 and GitHub renews it.
- `docs/crowelm-platform-spec.md`: a 732-line draft dated August 13, 2026, describing a move of the CroweLM chat product off a white-labeled Open WebUI deployment. It is a document. Nothing in it is built in this repository.

## Roadmap

Not built. The spec in `docs/` proposes a gateway, a console, and a data model. If that work happens it will live in another repository, not here.

## Limits

- This is the marketing page, not the gateway. The CroweLM chat product the page describes is not in this repository. The previous README pointed at `MichaelCrowe11/crowelogicwebapp` for it; that repository is private and its state was not checked for this README.
- Prices are hardcoded text (listed in code, `index.html` lines 330, 342, and 364): Solo $150 per month, Studio $250 per month, Company "Custom", and $50 per month off for a three-month prepay. Nothing checks them against Stripe or any other source. Treat them as page copy.
- The page describes streaming, tool calling, per-key rate and spend ceilings, and a usage endpoint. None of that can be exercised from this repository.
- The download link goes to `crowe-releases.yellow-block-3adc.workers.dev`, which returned `HTTP/2 200` on 2026-09-10. What it serves was not checked.
- No analytics, no forms, no JavaScript, no tests.

## License and contact

No license file. Contact: michael@crowelogic.com.
