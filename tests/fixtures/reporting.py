"""Versioned ownership markers and per-run artifact names, containing fixture data only."""
import os
from pathlib import Path
import re
import tempfile
from fixtures.isolation import FIXTURE_MARKER, MARKER_CONTENT
REPO = Path(__file__).resolve().parents[2]


def report_directory(repo=None):
    directory = (Path(repo).resolve() if repo is not None else REPO) / 'test-results'
    if directory.exists() or directory.is_symlink():
        if directory.is_symlink() or not directory.is_dir() or directory.resolve() != directory:
            raise ValueError('report root must be an owned non-symlink directory')
    else:
        directory.mkdir()
    return directory


def artifacts(kind):
    directory = report_directory()
    token = os.environ.get('POWER_TEST_RUN_ID', '')
    if not re.fullmatch('[A-Za-z0-9]+', kind): raise ValueError('invalid artifact kind')
    if token and not re.fullmatch('[A-Za-z0-9]{1,64}', token): raise ValueError('invalid test run token')
    path = Path(tempfile.mkdtemp(prefix=kind + '-' + (token + '-' if token else ''), dir=directory))
    (path / FIXTURE_MARKER).write_text(MARKER_CONTENT)
    return path
