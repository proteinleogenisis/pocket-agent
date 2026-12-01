"""Drive iPad screens through the accessibility inspector (no app install needed).
  ax.py list                     labels of the focusable items on the front screen
  ax.py press "label part" [N]   focus the Nth item whose label contains the text, and activate it
Only for setting up / testing Pocket Agent; it reads labels of whatever is on screen, so keep it to Settings and Pocket Agent."""
import asyncio, sys
from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.services.accessibilityaudit import AccessibilityAudit

async def main():
    cmd = sys.argv[1]
    lockdown = await create_using_usbmux()
    async with AccessibilityAudit(lockdown) as ax:
        want = sys.argv[2].lower() if len(sys.argv) > 2 else None
        nth = int(sys.argv[3]) if len(sys.argv) > 3 else 1
        hits = 0
        async for f in ax.iter_elements():
            cap = f.caption or ''
            if cmd == 'list': print(cap); continue
            if want in cap.lower():
                hits += 1
                if hits == nth:
                    await ax.perform_press(f.element.identifier)
                    await asyncio.sleep(1.0)
                    print('pressed:', cap); return
        if cmd == 'press': print('not found:', want); sys.exit(1)

asyncio.run(main())
