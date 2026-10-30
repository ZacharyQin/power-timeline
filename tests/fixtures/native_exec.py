"""Exec one exact ELF through a sealed memfd and a private readonly bwrap file.

This trusted launcher runs before the namespace, with no hardware/business code.
Only stdio survives bwrap; the temporary ELF descriptor is consumed by bind-data.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import sys

SEALS = fcntl.F_SEAL_WRITE | fcntl.F_SEAL_GROW | fcntl.F_SEAL_SHRINK | fcntl.F_SEAL_SEAL
PROGRAM = '/native/power-timeline-executable'
PLACEHOLDER = 'POWER_TIMELINE_SEALED_ELF_FD'


def sealed_elf(source, expected):
    if len(expected) != 64 or any(c not in '0123456789abcdef' for c in expected):
        raise ValueError('invalid expected native ELF hash')
    source_fd = os.open(source, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW)
    memory = None
    try:
        info = os.fstat(source_fd)
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 256 * 1024 * 1024:
            raise ValueError('invalid native ELF input')
        memory = os.memfd_create('power-timeline-elf', os.MFD_ALLOW_SEALING | os.MFD_CLOEXEC)
        digest = hashlib.sha256()
        prefix, size = b'', 0
        while block := os.read(source_fd, 1024 * 1024):
            if not prefix: prefix = block[:4]
            size += len(block)
            if size > 256 * 1024 * 1024: raise ValueError('native ELF exceeds size limit')
            digest.update(block)
            view = memoryview(block)
            while view: view = view[os.write(memory, view):]
        if prefix != b'\x7fELF' or digest.hexdigest() != expected:
            raise ValueError('native execution binary hash mismatch')
        os.fchmod(memory, 0o500)
        fcntl.fcntl(memory, fcntl.F_ADD_SEALS, SEALS)
        if fcntl.fcntl(memory, fcntl.F_GET_SEALS) != SEALS:
            raise RuntimeError('native ELF was not sealed')
        os.lseek(memory, 0, os.SEEK_SET)
        result, memory = memory, None
        return result
    finally:
        os.close(source_fd)
        if memory is not None: os.close(memory)


def main():
    # Arguments are produced only by NativeIsolation.command, not a shell.
    source, expected, receipt, identity, *command = sys.argv[1:]
    binding = json.loads(identity)
    at = command.index('--')
    if command[0] != '/usr/bin/bwrap' or command[at + 1] != PROGRAM:
        raise ValueError('sealed ELF launcher requires its fixed bwrap program')
    if command.count(PLACEHOLDER) != 1:
        raise ValueError('sealed ELF descriptor is missing or ambiguous')
    memory = sealed_elf(source, expected)
    descriptors = [memory]
    try:
        command[command.index(PLACEHOLDER)] = str(memory)
        auxiliary = {}
        for item in binding.pop('objects', []):
            target = item['destination']
            if target not in ('/native/fixture-core', '/native/production-core') or target in auxiliary:
                raise ValueError('invalid or duplicate native auxiliary object')
            fd = sealed_elf(item['source'], item['sha256'])
            descriptors.append(fd)
            auxiliary[target] = item['sha256']
            at = command.index('--remount-ro')
            command[at:at] = ['--perms', '0500', '--ro-bind-data', str(fd), target,
                              '--symlink', target, target + ' (deleted)']
        # bwrap copies the sealed bytes into private read-only executable binds.
        # current_exe() and independent guards use only these namespace paths.
        for fd in descriptors: os.set_inheritable(fd, True)
        proof = dict(binding, version=1, pid=os.getpid(), binary_sha256=expected,
                     sealed=True, readonly_program=PROGRAM, auxiliary_objects=auxiliary)
        with Path(receipt).open('x') as stream: json.dump(proof, stream, indent=2)
        os.execve(command[0], command, os.environ)
    finally:
        for fd in descriptors: os.close(fd)


if __name__ == '__main__': main()
