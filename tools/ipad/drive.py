"""Drive Safari on the iPad through Remote Automation (Settings → Apps → Safari → Advanced → Remote Automation).
Usage: drive.py URL 'js-before' KEYS 'js-after'     KEYS like "Left,Left,Right" (sent as real key presses)
Prints the JSON of js-before and js-after. Only for testing Pocket Agent / public pages."""
import asyncio, json, sys
from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.services.webinspector import WebinspectorService, SAFARI
from pymobiledevice3.services.web_protocol.driver import WebDriver
from pymobiledevice3.services.web_protocol.automation_session import KeyboardInteractionType as K

async def main(url, before, keys, after):
    ins = WebinspectorService(lockdown=await create_using_usbmux())
    await ins.connect()
    async with ins:
        app = await ins.open_app(SAFARI, 5)
        session = await ins.automation_session(app)
        d = WebDriver(session)
        try:
            await d.start_session(); await d.get(url); await asyncio.sleep(4)
            print('before:', json.dumps(await d.execute_script(before)))
            for k in [k for k in keys.split(',') if k]:
                await session.perform_keyboard_interactions([{"type": K.INSERT_BY_KEY, "key": f"{k}Arrow"}])
                await asyncio.sleep(0.6)
            print('after:', json.dumps(await d.execute_script(after)))
        finally:
            await session.stop_session()
    await ins.close()

asyncio.run(main(*sys.argv[1:5]))
