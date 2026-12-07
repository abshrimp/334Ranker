import asyncio

from patchright.async_api import async_playwright


async def main() -> None:
    async with async_playwright() as p:
        context = await p.chromium.launch_persistent_context(
            user_data_dir="./.patchright_profile",
            channel="chrome",
            headless=False,
            no_viewport=True,
        )
        page = context.pages[0] if context.pages else await context.new_page()
        await page.goto("https://x.com/login")
        print("ブラウザでログインしてください。完了後、Enter を押してください。")
        input()
        await context.storage_state(path="x_search_session.json")
        print("storage_state.json を保存しました。")
        await context.close()


if __name__ == "__main__":
    asyncio.run(main())