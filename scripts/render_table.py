"""Local-only rendering. No X access, no remote scripts or image fetches."""
import argparse
import base64
import json
import math
from pathlib import Path
import shutil
import struct
import sys
from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('html', type=Path)
    parser.add_argument('png', type=Path)
    parser.add_argument('--chromium', default='chromium')
    parser.add_argument('--scale', type=int, default=3)
    parser.add_argument('--font', type=Path)
    parser.add_argument('--require-apple-emoji', action='store_true')
    parser.add_argument('--html2canvas', type=Path)
    args = parser.parse_args()
    if args.require_apple_emoji and sys.platform != 'darwin':
        raise RuntimeError('Apple Color Emoji requires macOS')
    executable = shutil.which(args.chromium) or args.chromium
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=executable, headless=True,
                                    args=['--no-sandbox', '--disable-dev-shm-usage'])
        try:
            page = browser.new_page(viewport={'width': 800, 'height': 1000},
                                    device_scale_factor=args.scale, locale='ja-JP')
            page.route('**/*', lambda route: route.abort())
            page.set_content(args.html.read_text(encoding='utf-8'), wait_until='load')
            if args.font:
                # Supply the user's exact font only in browser memory. Never put the font in artifacts.
                encoded = base64.b64encode(args.font.read_bytes()).decode('ascii')
                page.evaluate('''async encoded => {
                    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
                    const face = new FontFace('Noto Sans JP', bytes.buffer, {weight:'bold', style:'normal'});
                    await face.load(); document.fonts.add(face);
                }''', encoded)
            page.evaluate('''async () => {
                await document.fonts.ready;
                await Promise.all([...document.images].map(i => i.decode().catch(() => {})));
            }''')
            if args.require_apple_emoji:
                # Force a visible, laid-out and painted emoji before asking CDP.
                page.evaluate("""async () => {
                    const span = document.createElement('span');
                    span.id = 'emoji-font-probe';
                    Object.assign(span.style, {
                        fontFamily: '"Apple Color Emoji"', fontSize: '32px',
                        position: 'fixed', top: '8px', left: '8px',
                        display: 'inline-block', zIndex: '2147483647',
                        color: '#000', background: '#fff', visibility: 'visible'
                    });
                    span.textContent = '\U0001f3c6';
                    document.body.append(span);
                    await document.fonts.ready;
                    span.getBoundingClientRect();
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                }""")
                locator = page.locator('#emoji-font-probe')
                session = page.context.new_cdp_session(page)
                try:
                    session.send('DOM.enable')
                    session.send('CSS.enable')
                    fonts = []
                    for attempt in range(3):
                        # Capture in memory only, forcing a compositor paint.
                        locator.screenshot(animations='disabled')
                        doc = session.send('DOM.getDocument')
                        probe = session.send('DOM.querySelector', {
                            'nodeId': doc['root']['nodeId'], 'selector': '#emoji-font-probe'})
                        fonts = session.send('CSS.getPlatformFontsForNode',
                                             {'nodeId': probe['nodeId']})['fonts']
                        if any('Apple Color Emoji' in f['familyName'] and f['glyphCount'] > 0
                               for f in fonts):
                            break
                        page.wait_for_timeout(200)
                    else:
                        raise RuntimeError(f'Apple Color Emoji verification failed after paint: {fonts}')
                finally:
                    locator.evaluate('(e) => e.remove()')
                    session.detach()
            table = page.locator('#table')
            box = table.bounding_box()
            if not box or abs(box['width'] - 589) > 0.01:
                raise RuntimeError(f'Unexpected table dimensions: {box}')
            # Expand the viewport rather than clipping long names or extra tied rows.
            page.set_viewport_size({'width': 800, 'height': max(1000, math.ceil(box['y'] + box['height'] + 16))})
            if args.html2canvas:
                page.add_script_tag(path=str(args.html2canvas.resolve()))
                result = page.evaluate('''async scale => {
                    const canvas = await html2canvas(document.querySelector('#table'), {scale});
                    return canvas.toDataURL('image/png').split(',')[1];
                }''', args.scale)
                args.png.write_bytes(base64.b64decode(result))
            else:
                table.screenshot(path=str(args.png), scale='device', animations='disabled')
            with args.png.open('rb') as f:
                f.seek(16)
                width, height = struct.unpack('>II', f.read(8))
            print(json.dumps({'table_css_px': box, 'png_px': [width, height],
                              'renderer': 'html2canvas' if args.html2canvas else 'chromium',
                              'original_font_supplied': bool(args.font)}, ensure_ascii=False))
        finally:
            browser.close()

if __name__ == '__main__':
    main()
