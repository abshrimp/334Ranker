# MC-QA-CDP-001 — dedicated hosted CDP test fixture

This independent Linux QA harness is restricted to
`https://x.ebii.net/`, a dedicated operator-owned mock UI planned outside this
repository. It never integrates with production X collection. No fixture HTML,
existing browser profile, authentication credentials or configurable target URL
are included. Run only once the dedicated site is deployed and ready for QA.

## Page contract

The developer of the mock site should provide:

- The root page at `https://x.ebii.net/`, with TLS and same-origin assets only.
- The root element marked with `data-qa-fixture="cdp-input-v1"`.
- A visible test button `#target` and a scrollable element `#scrollbox`; both
  must be wholly visible in a 900 × 700 test viewport, with at least 40 CSS px
  clearance to the right of the button for the boundary test.
- The button must cause no real external interaction or irreversible action.
- `window.qaReset()` clears event records, click count and scroll position.
- `window.qaSnapshot()` returns an object with `events` (array), `clicks`
  (number), `ticks` (a periodically increasing number), and `scrollTop`
  (number), and `signedIn` (boolean mock session state, not a real account).
  Set `signedIn` to true for the authenticated fixture test and false to
  exercise the unauthenticated stop condition. Each event record contains `type`, `x`, `y`, and optionally
  `t_ms`, `delta_y`, and `target`. Log pointermove, pointerenter,
  pointerleave, click, wheel, and scroll events. Pointer enter/leave must refer
  to the test button.
- No login, CDN, external images, analytics, redirects, or third-party
  resources. This harness will reject other origins or document navigation.

The runner lives alongside the production CDP collector as
`x_search/x_search/cdp_collector_ebii.py`, but does not import it or share
its session/profile configuration. Its `run_search` and `scroll_search`
functions test the fixture's input-event handling rather than real X search.
The runner checks the fixture marker and API before emitting test input,
checks the synthetic session through `signed_in()`, reads element geometry
from the page, and stops before sending input if the mock session is absent
or any assertion fails.
The button case exercises the curve, coordinate perturbation and boundary
overshoot/re-entry. Before the wheel case it moves from the last pointer
position into the scroll panel and verifies wheel handling there.
These are bounded UI QA cases, not an account-suspension avoidance mechanism.

## Search response contract case

The optional `--case search` checks the same search response format,
pagination semantics and error classification as the production collector,
independently of the input-event case. It uses the existing pure parser and
error types; it does not launch a production search or dispatch mouse events.

For this case, the fixture must expose a synchronous
`window.qaSearchContract()` returning the following synthetic response
envelopes (from the mock implementation, without real accounts or data):

- `pages`: exactly two successful envelopes. Each envelope contains `status`
  (integer), optional `headers` (object), and `body` (the raw JSON string).
  The optional `base64Encoded` flag follows the CDP response format.
  Page 1 contains only synthetic post ID `1001` and a nonempty bottom cursor.
  Page 2 contains IDs `1001` and `1002` and a terminal bottom cursor or
  bottom termination instruction. Use the existing search timeline JSON shape.
- `errors`: six envelopes keyed by `unauthorized` (401), `forbidden` (403),
  `rateLimited` (429), `temporary` (503), `challenge` (403 with
  `cf-mitigated: challenge`), and `malformed` (200 with malformed JSON).

The case checks parsed IDs, duplicate removal, cursor termination and error
classes; reports contain assertion names and outcomes rather than response
bodies. The fixture marker and synthetic signed-in check remain required.
The input and search cases run separately.

## Setup and run

Requirements: Linux with unprivileged user/network namespaces and iproute2
(`ip`); working sandboxed Chrome or Chromium on PATH; Python 3.10+ and
websocket-client. Install dependencies on the host:

```bash
python -m pip install websocket-client pytest
python x_search/x_search/cdp_collector_ebii.py --case input
python x_search/x_search/cdp_collector_ebii.py --case search
python -m pytest qa/cdp_local/tests
```

The browser runs in a fresh network namespace with only loopback active.
A filesystem Unix socket connects a loopback proxy to a host-side gateway
that only accepts CONNECT for `x.ebii.net:443` and only connects to publicly
routable resolved addresses. Chrome validates TLS normally. CDP Fetch
independently rejects any request outside the exact HTTPS origin and rejects
unexpected document navigations. No ordinary-network fallback or sandbox
bypass is provided. The gateway allows traffic to the dedicated QA host, not
to any other websites. Host-side DNS lookup is needed for that host.

## Configuration

`config.json` defines the seed, independent feature switches and bounded
parameters. Unknown keys and invalid ranges are rejected.

| Key | Default | Meaning |
| --- | --- | --- |
| seed | 334 | Reproducible input plan |
| bezier_enabled / noise_enabled / overshoot_enabled | true | Curve, coordinate perturbation and button-boundary test |
| pause_enabled / scroll_enabled / click_enabled | true | Timer, scrolling and button-event tests |
| steps_min / steps_max | 8 / 16 | Number of test movement events |
| control_offset_px / noise_px / overshoot_px | 30 / 2 / 12 | Spatial bounds in CSS pixels |
| step_wait_min_ms / step_wait_max_ms | 10 / 30 | Inter-event delay bounds |
| pause_min_ms / pause_max_ms | 100 / 250 | Timer interval bounds |
| scroll_rounds | 2 | Number of wheel inputs |
| scroll_min_px / scroll_max_px | 120 / 240 | Wheel delta bounds |

Seed reproduces the planned inputs, not browser timing or wall-clock timestamps.

## Results

Output: `results/cdp-local-qa/` (Git-ignored), or specify `--output`.
Each run replaces `events.jsonl` (input and DOM events, assertion results)
and `report.json` (status, seed, isolation status and per-case checks).
Failures return a nonzero exit code and clean up the browser/gateway.
The included verification log is a real blocked startup, not a successful
browser test. The development environment could not establish isolated execution;
no connection to the hosted fixture was attempted. A real browser test awaits
deployment of the dedicated page and a supported Linux host.
