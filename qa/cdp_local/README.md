# MC-QA-CDP-001 — local CDP input fixture

Standalone Linux quality-assurance harness for the static fixture at
`http://127.0.0.1:8080/`. It is **not** part of the 334Ranker collectors, does
not import them, and has no option to select an external website, session
file, existing browser profile, or remote CDP endpoint.

## Requirements and setup

- Linux with unprivileged user/network namespaces enabled, `unshare`, and
  iproute2 (`ip`). The namespace must permit bringing its loopback interface up.
- A working, sandboxed Google Chrome or Chromium executable on PATH.
- Python 3.10+ and `websocket-client`.

Install dependencies on the host before the isolated run:

```bash
python -m pip install websocket-client pytest
```

From the repository root:

```bash
python qa/cdp_local/run.py
python -m pytest qa/cdp_local/tests
```

The runner creates a fresh unprivileged network namespace, enables only its
loopback interface, and verifies interface and route configuration before
starting the fixture and Chrome. No external interfaces are available. Browser
requests are additionally restricted to the exact fixture URL and its local
favicon by CDP Fetch; unexpected URLs stop the test. There is no fallback to
the ordinary host network, no existing Chrome profile, and no browser
sandbox-disabling switch. On a machine where isolation cannot be established,
the runner generates a failure report without starting Chrome.

## Configuration

`config.json` is the default. All six features have independent boolean
switches. The base pointer movement is a straight line if the curve switch is
off. The fixture button lies near the fixed pointer target; an overshoot crosses
its right edge so leave and re-entry events can be tested.

| Key | Default | Meaning |
| --- | --- | --- |
| seed | 334 | Reproducible input plan |
| bezier_enabled | true | Quadratic trajectory with randomized control point |
| noise_enabled | true | Intermediate coordinate perturbation |
| overshoot_enabled | true | Cross the fixture button edge and return |
| pause_enabled | true | Timer-state validation during a bounded idle interval |
| scroll_enabled | true | Scroll fixture panel and validate events and position |
| click_enabled | true | Click fixture button and validate event count |
| steps_min / steps_max | 8 / 16 | Number of move events before optional overshoot |
| control_offset_px / noise_px / overshoot_px | 30 / 2 / 12 | Spatial bounds in CSS pixels |
| step_wait_min_ms / step_wait_max_ms | 10 / 30 | Inter-event delay bounds |
| pause_min_ms / pause_max_ms | 100 / 250 | Idle interval bounds |
| scroll_rounds | 2 | Number of wheel inputs |
| scroll_min_px / scroll_max_px | 120 / 240 | Wheel delta bounds |

Unknown keys, invalid types, out-of-range values and inverted ranges are rejected.
The target and browser URL are not configurable. The seed makes the **planned**
input sequence repeatable; OS/browser scheduling and actual event timestamps are
not expected to be identical.

## Results

The default output directory is `results/cdp-local-qa/` (Git-ignored).
Use `--output` to choose another local directory.

- `events.jsonl`: ordered input/DOM events, elapsed times, coordinates, fixture
  assertions, and failure details.
- `report.json`: target, seed, isolation status, per-case results, final status,
  and safe failure reason.

Both output files are replaced on each run. A failed assertion or unexpected URL
produces a nonzero exit status. Ctrl+C stops the test; browser and server cleanup
is performed on exit.

The isolated runner is intentionally separate from PR #22's production request
pacing. No change to the X search path is required.

## Verification in the development environment

The included `verification/blocked-report.json` and
`verification/blocked-events.jsonl` are the actual startup failure from the
development environment, not successful browser-event logs. The environment
denied activating the isolated loopback interface; the runner correctly stopped
before starting Chrome. A full real-browser run on a Linux host meeting the
requirements above remains necessary for acceptance. The mocked unit tests
cover deterministic input planning, switches, assertions, URL rejection and
fail-closed isolation.
