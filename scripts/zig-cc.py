#!/usr/bin/env python3
"""C compiler/linker targeting SteamOS-compatible x86-64 glibc 2.31."""
import os
import shutil
import sys
from pathlib import Path
zig = os.environ.get('POWER_ZIG') or shutil.which('zig')
if zig:
    command = [str(Path(zig).resolve()), 'cc']
else:
    command = [sys.executable, '-m', 'ziglang', 'cc']
# cc-rs may supply Rust's four-part target after detecting Clang; Zig uses its
# own three-part spelling and this wrapper owns that one target explicitly.
arguments = []
skip = False
for argument in sys.argv[1:]:
    if skip:
        skip = False
        continue
    if argument in ('-target', '--target'):
        skip = True
        continue
    if argument.startswith('--target='):
        continue
    arguments.append(argument)
# Zig caches are build inputs/outputs, never part of the plugin archives.
os.execvpe(command[0], [*command, '-target', 'x86_64-linux-gnu.2.31', *arguments], os.environ)
