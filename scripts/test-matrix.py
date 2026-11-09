#!/usr/bin/env python3
"""Keep the maintained regression inventory in sync with production modules."""
from pathlib import Path
import re
from rust_test_parity import validate_inventory, summary
ROOT = Path(__file__).resolve().parents[1]
text = (ROOT / 'TESTING.md').read_text()
modules = [ROOT / 'main.py', *((ROOT / 'backend-rs/src').glob('*.rs')), *((ROOT / 'py_modules').glob('*.py')), *((ROOT / 'src').glob('*.ts')), *((ROOT / 'src').glob('*.tsx'))]
modules = [file.relative_to(ROOT).as_posix() for file in modules if file.name not in ('__init__.py', 'types.ts') and not file.name.endswith(('.d.ts', '_tests.rs'))]
missing = [name for name in modules if '`' + name + '`' not in text]
if missing: raise SystemExit('Add a real regression and inventory entry for: ' + ', '.join(sorted(missing)))
for name in re.findall(r'`(tests/[^`*]+)`', text):
    if not (ROOT / name).exists(): raise SystemExit('Stale test reference: ' + name)
print(f'Coverage inventory: {len(modules)} production modules mapped')
print('Rust behavioral parity:', summary(validate_inventory(ROOT)))
