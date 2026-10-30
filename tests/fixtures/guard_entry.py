"""Bootstrap the real Sailing guard inside the same process-local fixture guard."""
import sys
from pathlib import Path

sys.dont_write_bytecode = True
root, repo, artifacts, directory, session, owner = sys.argv[1:]
repo = Path(repo).resolve(strict=True)
sys.path.insert(0, str(repo / 'tests'))
sys.path.insert(0, str(repo))
from fixtures.isolation import HostIsolation

isolation = HostIsolation(Path(root), repo, artifacts=Path(artifacts) if artifacts else None, allowed_pids=(int(owner),))
# Coverage loads its native tracer before installing the process-local boundary;
# both its config and output must first pass the same ownership checks.
isolation.guard_environment()
import os
if os.environ.get('COVERAGE_PROCESS_START'):
    import coverage
    if coverage.Coverage.current() is None:
        coverage.process_startup()
isolation.install()
# Validate again after the child boundary is installed; the record may have changed.
isolation.guard_command(directory, session, int(owner))
from py_modules.sailing import run_guard
run_guard(directory, session, int(owner))
