"""Validated launch of the real recovery guard, also used by legacy unit tests."""
import asyncio
import contextlib
import os
from pathlib import Path
from unittest.mock import patch

REPO = Path(__file__).resolve().parents[2]


def environment(isolation):
    """Build a child environment in an unguarded unit-test parent."""
    overrides = {}
    if os.environ.get('COVERAGE_PROCESS_START'):
        if isolation.artifacts is None: raise ValueError('guard coverage needs owned artifacts')
        overrides['COVERAGE_FILE'] = str(isolation.artifacts / '.coverage.guard')
    with patch.dict(os.environ, overrides): return isolation.guard_environment()


class GuardLauncher:
    def __init__(self, isolation): self.isolation = isolation
    async def __call__(self, *args, **kwargs):
        expected = ('/usr/bin/python3', str(REPO / 'py_modules/sailing.py'), 'guard')
        if tuple(map(str, args[:3])) != expected or len(args) != 6:
            raise PermissionError('unexpected fixture child process')
        if kwargs != {'start_new_session': True, 'stdout': -3, 'stderr': None}:
            raise PermissionError('unexpected fixture guard options')
        command = self.isolation.guard_command(args[3], args[4], int(args[5]))
        kwargs['stdout'] = asyncio.subprocess.PIPE
        return await asyncio.create_subprocess_exec(*command, env=self.isolation.guard_environment(), **kwargs)
