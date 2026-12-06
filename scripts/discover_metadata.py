"""Read public X metadata in an ordinary, isolated Chrome context.

No login, imported cookies, challenge solving, fingerprint changes or synthetic events.
Only the public script URLs and feature switches leave the browser.
"""
import argparse
import json
import re
import shutil
import sys
import time
from playwright.sync_api import sync_playwright, Error as PlaywrightError

MAIN = re.compile(r"^https://abs\.twimg\.com/responsive-web/client-web/main\.[A-Za-z0-9_-]+\.js$")
MAX = 20_000_000


class MetadataError(Exception):
    pass


def check_page(page):
    if page.url.split("/")[2:3] != ["x.com"]:
        raise MetadataError("Public metadata navigation left x.com; stopped")
    if page.locator("iframe[src*='challenges.cloudflare.com'], #challenge-form, #cf-challenge-running, #cf-turnstile").count():
        raise MetadataError("Public metadata challenge detected; stopped")
    if re.search(r"just a moment|access denied|attention required|verify you are human", page.title(), re.I):
        raise MetadataError("Public metadata access challenge or denial; stopped")


def snapshot(page, timeout_ms):
    deadline = time.monotonic() + timeout_ms / 1000
    while True:
        check_page(page)
        data = page.evaluate("""() => ({
            scripts: Array.from(document.scripts, s => s.src).filter(Boolean),
            featureSwitch: window.__INITIAL_STATE__?.featureSwitch ?? null,
            hasInlineState: Array.from(document.scripts).some(s => !s.src &&
                s.textContent.includes('window.__INITIAL_STATE__'))
        })""")
        urls = sorted(set(u for u in data["scripts"] if MAIN.fullmatch(u)))
        if len(urls) > 1:
            raise MetadataError("Public metadata main.js ambiguous; stopped")
        if len(urls) == 1 and data["featureSwitch"]:
            return {"scripts": urls, "featureSwitch": data["featureSwitch"]}
        if len(urls) == 1 and data["hasInlineState"]:
            # State may have been consumed by the app. Parse the inline literal in Node.
            html = page.content()
            if len(html) > MAX:
                raise MetadataError("Public metadata HTML too large")
            return {"html": html}
        if time.monotonic() >= deadline:
            raise MetadataError("Public metadata unavailable (main.js candidates: %d, initial feature state: %s); stopped" %
                                (len(urls), bool(data["featureSwitch"])))
        page.wait_for_timeout(250)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--chromium", default="chromium")
    p.add_argument("--timeout-ms", type=int, default=20000)
    args = p.parse_args()
    executable = shutil.which(args.chromium) or args.chromium
    navigation_responses = []
    phase = 'playwright-start'
    try:
        with sync_playwright() as pw:
            phase = 'chrome-launch'
            browser = pw.chromium.launch(executable_path=executable, headless=True)
            try:
                phase = 'context-create'
                context = browser.new_context()
                page = context.new_page()
                phase = 'navigation'
                def observe_response(res):
                    try:
                        if not res.request.is_navigation_request() or res.request.frame != page.main_frame:
                            return
                        from urllib.parse import urlsplit
                        host = urlsplit(res.url).hostname
                        if host != "x.com":
                            host = "other-host"
                        record = {
                            "host": host,
                            "status": res.status,
                            "challenge": res.headers.get("cf-mitigated") == "challenge",
                            "server": "cloudflare" if "cloudflare" in res.headers.get("server", "").lower() else "other",
                        }
                        if len(navigation_responses) < 10:
                            navigation_responses.append(record)
                    except PlaywrightError:
                        pass

                page.on("response", observe_response)
                # CDP also reports HTTP responses for navigations that Chromium
                # rejects before Playwright creates a Response object.
                session = context.new_cdp_session(page)
                session.send("Network.enable")

                def observe_cdp(event):
                    if event.get("type") != "Document":
                        return
                    from urllib.parse import urlsplit
                    res = event.get("response", {})
                    if urlsplit(res.get("url", "")).hostname != "x.com":
                        return
                    headers = {k.lower(): str(v) for k, v in res.get("headers", {}).items()}
                    record = {"host": "x.com", "status": res.get("status"),
                              "challenge": headers.get("cf-mitigated") == "challenge",
                              "server": "cloudflare" if "cloudflare" in headers.get("server", "").lower() else "other"}
                    if len(navigation_responses) < 10 and record not in navigation_responses:
                        navigation_responses.append(record)

                session.on("Network.responseReceived", observe_cdp)
                response = page.goto("https://x.com/", wait_until="domcontentloaded", timeout=args.timeout_ms)
                if response is None:
                    raise MetadataError("Public metadata navigation returned no response")
                if not response.ok:
                    raise MetadataError("Public metadata HTTP %d; stopped" % response.status)
                if response.headers.get("cf-mitigated") == "challenge":
                    raise MetadataError("Public metadata challenge detected; stopped")
                phase = 'snapshot'
                data = snapshot(page, args.timeout_ms)
                output = json.dumps(data, ensure_ascii=True, separators=(",", ":"))
                if len(output) > MAX:
                    raise MetadataError("Public metadata snapshot too large")
                print(output)
            finally:
                browser.close()
    except MetadataError as exc:
        print(json.dumps({"error": str(exc)}))
    except PlaywrightError as exc:
        # Only log a bounded, classified diagnostic; never emit HTML, URLs with
        # query parameters, browser command lines, cookies, or full exception text.
        message = str(exc)
        network = re.search(r"net::ERR_[A-Z0-9_]+", message)
        if network:
            reason = network.group(0)
        elif "Execution context was destroyed" in message:
            reason = "execution-context-destroyed"
        elif "Target page, context or browser has been closed" in message:
            reason = "target-closed"
        elif "Timeout" in type(exc).__name__:
            reason = "timeout"
        else:
            reason = "playwright-error"
        details = "; ".join("HTTP %s (%s%s)" % (r["status"], r["server"],
                            ", challenge" if r["challenge"] else "")
                            for r in navigation_responses)
        print(json.dumps({"error": "Public metadata browser failed at %s (%s); %s; stopped" %
                          (phase, reason, details or "no document response observed")}))


if __name__ == "__main__":
    main()
