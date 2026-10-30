"""A final snapshot cannot substitute for observed zero exit and full cleanup."""
import json
from pathlib import Path
import re


def owned_json(path):
    path = Path(path)
    if path.is_symlink() or not path.is_file(): raise ValueError('lifecycle evidence must be a regular file')
    return json.loads(path.read_text())


def validate_fixture_exit(record, metadata, ready, cleanup, receipt, root_exists):
    def identity(value):
        return value.get('version') == 1 and all(value.get(key) == expected for key, expected in (
            ('run_id', record['run_id']), ('owner', record['owner']), ('source_fingerprint', record['source_fingerprint']), ('instance', metadata.get('instance'))))
    if not re.fullmatch('[a-f0-9]{32}', metadata.get('instance', '')) or not identity(cleanup) or cleanup.get('pid') != ready.get('pid') or cleanup.get('root') != ready.get('root') or any(cleanup.get(key) is not True for key in ('runtime_closed', 'coverage_saved', 'root_removed')) or root_exists is not False:
        raise ValueError('fixture cleanup incomplete or invocation mismatch')
    if not identity(receipt) or any(receipt.get(key) is not True for key in ('passed', 'observed_exit', 'cleanup_passed')) or type(receipt.get('exit_code')) is not int or receipt['exit_code'] != 0 or receipt.get('signal', 'missing') is not None or receipt.get('forced') is not False or receipt.get('pid') != ready.get('pid') or receipt.get('root') != ready.get('root') or receipt.get('supervisor_pid') != ready.get('supervisor_pid') or any(type(ready.get(key)) is not int or ready[key] <= 0 for key in ('pid', 'supervisor_pid')):
        raise ValueError('fixture has no successful supervised process-exit receipt')
    return receipt


def require_fixture_exit(record, directory):
    directory = Path(directory)
    metadata = owned_json(directory / '.run.json')
    ready = owned_json(directory / 'server.json')
    cleanup = owned_json(directory / 'server-cleanup.json')
    receipt = owned_json(directory / 'fixture-exit.json')
    return validate_fixture_exit(record, metadata, ready, cleanup, receipt, Path(ready['root']).exists())
