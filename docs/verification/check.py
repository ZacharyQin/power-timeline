#!/usr/bin/env python3
"""Run bounded Power Timeline models with pinned TLC, in an owned scratch folder."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
SHA = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88'
# Each entry holds the finite scope, property list and independently toggled counterexamples.
MODELS = {
    'lifecycle': ('Lifecycle', {}, {
        'EarlyUnload': ('UnloadReaps', False), 'EarlyAck': ('AckAfterClose', False),
        'AllowStartupCancel': ('StartupCancelReaps', False),
    }),
    'storage': ('Storage', {'MaxId': 2}, {
        'UnsafeDelete': ('JournalBeforeDelete', False), 'ReplayOnRead': ('AtMostOnce', False),
        'LoseFence': ('StatusFence', False), 'SkipRestore': ('RestoreBeforeDelete', False),
        'AllowOldTerminal': ('TerminalFence', False),
    }),
    'sailing': ('Sailing', {}, {
        'SkipReady': ('ReadyBeforeWrite', False), 'SkipPending': ('RecoveredOwnerLoss', False),
        'IgnoreNative': ('NativeWins', False),
    }),
    'fan': ('Fan', {}, {
        'SkipJournal': ('JournalBeforeMaximum', False), 'IgnoreConflict': ('RespectExternalOnRestore', False),
        'ReverseRestore': ('AutomaticBeforeOS', False),
        'SkipTakeoverRecheck': ('PreserveNewManualTarget', False),
        'AllowTakeoverRace': ('PreserveNewManualTarget', True),
    }),
    'recording': ('Recording', {'MaxSamples': 3}, {
        'BridgeGap': ('NoEnergyAcrossGap', False), 'PublishBeforeCommit': ('CommitBeforePublish', False),
    }),
    'snapshot': ('Snapshot', {}, {
        'IgnoreRetired': ('NoRetiredEpoch', False), 'IgnoreRevision': ('NoRevisionRollback', False),
        'IgnoreEventFence': ('NoCrossEpochPullClobber', False),
    }),
    'updater': ('Updater', {}, {
        'PollutePluginsDir': ('NeverPollutePluginsDir', False),
        'SnapshotBeforeDrop': ('GuardReleasedBeforeSnapshot', False),
        'DropHandoffOnFirstLoad': ('NoBlackoutAfterReload', False),
    }),
    'fan_ui': ('FanUi', {}, {
        'LumpAttribution': ('AccurateAttribution', False),
        'BlameUnverifiedPlugin': ('ConservativeOwnerHint', False),
        'ToastOnPassiveConflict': ('PassiveConflictSilence', False),
        'DropPreemptionToast': ('ActivePreemptionNotified', False),
        'LeaveConflictTabsEnabled': ('TabLockAndBannerCoherence', False),
        'ShowHealthyOnConflict': ('CrossSurfaceStatusAlignment', False),
        'RetainStaleConflictSession': ('AutoRecoverAfterConflictRelease', False),
    }),
}
EXTRA_RULES = {'sailing': ['PendingBeforeWrite']}
EXTRA_WITNESSES = {'SkipPending': ['PendingBeforeWrite']}


def config(model, case='reference', *, focus=None):
    _, bounds, switches = MODELS[model]
    values = {**bounds, **{key: key == case for key in switches}}
    if case == 'chart' and model == 'storage':
        values['MaxId'] = 1
    rules = list(dict.fromkeys(rule for rule, _ in switches.values())) + EXTRA_RULES.get(model, [])
    return 'INIT Init\nNEXT Next\nCONSTANTS\n' + ''.join(
        f'  {key} = {str(value).upper()}\n' for key, value in values.items()
    ) + ('INVARIANT\n' + '\n'.join(f'  {rule}' for rule in ([focus] if focus else rules)) + '\n')


def tools():
    jar = Path(os.environ.get('TLA2TOOLS', '')).expanduser()
    if not jar.is_file() or hashlib.sha256(jar.read_bytes()).hexdigest() != SHA:
        raise SystemExit('Set TLA2TOOLS to the official tla2tools.jar v1.7.4 (checksum in README.md).')
    java = shutil.which(os.environ.get('JAVA', 'java'))
    if not java:
        raise SystemExit('Set JAVA to a Java 11+ executable.')
    return [java, '-XX:+UseParallelGC', '-Xmx512m', '-cp', str(jar.resolve()), 'tlc2.TLC',
            '-workers', '1', '-fp', '0']


def check(command, out, model, case, expected=None):
    name = MODELS[model][0]
    tag = f'{model}.{case}' + (f'.{expected}' if expected else '')
    with tempfile.TemporaryDirectory(prefix='power-tlc-') as tmp:
        root = Path(tmp)
        shutil.copyfile(ROOT / model / f'{name}.tla', root / f'{name}.tla')
        text = config(model, case, focus=expected)
        (root / f'{name}.cfg').write_text(text)
        result = subprocess.run([command[0], f'-Djava.io.tmpdir={root}', *command[1:], name], cwd=root,
                                text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
    (out / f'{tag}.cfg').write_text(text)
    (out / f'{tag}.log').write_text(result.stdout)
    failures = re.findall(r'^Error: Invariant (\w+) is violated', result.stdout, re.M)
    count = re.search(r'(\d+) states generated, (\d+) distinct states found', result.stdout)
    ok = (result.returncode == 0 and not failures and count is not None) if expected is None else (
        result.returncode in {11, 12} and failures == [expected])
    return dict(model=model, case=case, expected=expected, observed=failures,
                states=int(count[2]) if count else None, exit=result.returncode, matched=ok)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model', choices=['all', *MODELS])
    parser.add_argument('--out', type=Path)
    parser.add_argument('--suite', action='store_true', help='require reference pass and verify each mutation and residual environment counterexample')
    parser.add_argument('--reference', action='store_true', help='check only the reference scope, without the separately identified environment/response paths')
    parser.add_argument('--config', metavar='CASE', help='print config (reference, chart, or a switch name) without running TLC')
    args = parser.parse_args()
    if args.config:
        if args.model == 'all' or args.config not in {'reference', 'chart', *MODELS[args.model][2]}:
            parser.error('--config requires one model and a valid case')
        print(config(args.model, args.config), end='')
        return
    if not args.out or args.suite and args.reference:
        parser.error('use --out NEW_DIRECTORY and choose at most one mode')
    command = tools()
    args.out.mkdir(parents=True)
    jobs = []
    for model in MODELS if args.model == 'all' else [args.model]:
        jobs.append((model, 'reference', None))
        for case, (rule, observed) in MODELS[model][2].items():
            if args.suite or (observed and not args.reference):
                jobs.append((model, case, rule))
                if args.suite:
                    jobs.extend((model, case, extra) for extra in EXTRA_WITNESSES.get(case, []))
    with ThreadPoolExecutor(max_workers=3) as pool:
        rows = list(pool.map(lambda job: check(command, args.out, *job), jobs))
    payload = dict(mode='suite' if args.suite else 'reference' if args.reference else 'audit', results=rows)
    (args.out / 'summary.json').write_text(json.dumps(payload, indent=2) + '\n')
    for row in rows:
        print(row['model'], row['case'], row['states'], ','.join(row['observed']) or 'PASS', 'matched' if row['matched'] else 'UNEXPECTED')
    raise SystemExit(0 if all(row['matched'] for row in rows) and (args.suite or args.reference or not any(row['observed'] for row in rows)) else 1)


if __name__ == '__main__':
    main()
