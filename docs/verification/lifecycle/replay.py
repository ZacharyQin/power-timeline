"""Replay cancellation during the native identity handshake using the host test fixture."""
import argparse
import asyncio
from pathlib import Path
import sys
from unittest.mock import AsyncMock, Mock, patch
import types
import importlib.util


async def replay(root):
    sys.path.insert(0, str(root / 'tests'))
    from test_native_host import Process

    spec = importlib.util.spec_from_file_location('power_timeline_host', root / 'main.py')
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, {'decky': types.SimpleNamespace(logger=Mock(), emit=AsyncMock())}):
        spec.loader.exec_module(module)
    handshake = asyncio.Event()
    child = Process()
    write = child.stdin.write

    def block_identity(frame):
        if b'"method":"get_backend_info"' in frame:
            child.respond = False
            write(frame)
            handshake.set()
        else:
            child.respond = True
            write(frame)

    child.stdin.write = block_identity
    plugin = module.Plugin()
    plugin._command = lambda: (['owned-fixture'], {})
    with patch.object(module.asyncio, 'create_subprocess_exec', AsyncMock(return_value=child)):
        startup = asyncio.create_task(plugin._main())
        try:
            await asyncio.wait_for(handshake.wait(), 1)
            startup.cancel()
            await asyncio.gather(startup, return_exceptions=True)
            assert plugin._ready.is_set(), 'startup did not release the readiness barrier'
            return child.returncode is None
        finally:
            if child.returncode is None:
                child.exit(0)
            await plugin._unload()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path, nargs='?', default=Path(__file__).resolve().parents[3])
    live = asyncio.run(replay(parser.parse_args().root.resolve()))
    print(f'StartupCancelReaps: {"FAIL: child still running" if live else "PASS"}')
    sys.exit(int(live))
