"""Archive boundaries, matching sources and failed-build protection."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import warnings
import zipfile

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT / "scripts"))
from package_files import API_PREFIX, PackageFiles, SOURCE_ROOT_FILES, archive_content_manifest
from backend_build import fingerprint


class PackagingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.linkage = patch('system_sqlite.validate_linkage', return_value=['libsqlite3.so.0'])
        self.linkage.start()
        self.addCleanup(self.linkage.stop)
        self.root = Path(self.temp.name) / "project"
        self.root.mkdir()
        for name in SOURCE_ROOT_FILES:
            self.write(name, "fixture\n")
        self.write(".packageignore", (PROJECT / ".packageignore").read_text())
        self.write("package.json", json.dumps({"name": "power-timeline", "version": "1.2.3"}))
        self.write("plugin.json", json.dumps({"name": "Power Timeline"}))
        for name in ("licenses/REBUILD.txt", "licenses/LGPL-2.1.txt", "licenses/assets/NOTICE.txt"):
            self.write(name, "license fixture\n")
        self.write("licenses/decky-api-tsconfig.json", "{}\n")
        self.write("src/index.tsx", "export default 1;\n")
        self.write("src/thermalField.json", "{}\n")
        self.write("py_modules/recorder.py", "pass\n")
        self.write("docs/readme/README.zh-CN.md", "readme\n")
        self.write("dist/index.js", "export default 1;\n")
        for name in ("front-hardware.webp", "front-hardware-lcd.webp", "front-rotor.webp", "front-fan-front.webp"):
            self.write("src/assets/" + name, b"RIFFfixtureWEBP")
            self.write("dist/" + name, b"RIFFfixtureWEBP")
        self.files = PackageFiles(self.root)
        binary = b'\x7fELF\x02' + b'POWER_TIMELINE_PRODUCTION_V1 owned packaging fixture'
        self.write('bin/power-timeline-core', binary).chmod(0o755)
        import hashlib
        self.write('bin/backend.json', json.dumps(dict(version='1.2.3', protocol=1, fixture=False,
                   target='x86_64-unknown-linux-gnu', sqlite_linkage='system', sqlite_minimum='3.42.0',
                   needed=['libsqlite3.so.0'], sha256=hashlib.sha256(binary).hexdigest(), source_sha256=fingerprint(self.root))))
        self.write("dist/notices.json", json.dumps({
            "entries": [{"documents": [{"text": path.read_text()} for path in
                                      [self.root / "LICENSE", *self.files.licenses()]]}],
            "sourceArchive": {"name": "power-timeline-1.2.3-sources.zip",
                              "url": "https://github.com/ZacharyQin/power-timeline/raw/sources/power-timeline-1.2.3-sources.zip"},
        }))

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content.encode() if isinstance(content, str) else content)
        return path

    def sources(self):
        output = self.root / "dist/license-sources.zip"
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
            for path in self.files.sources():
                archive.write(path, path.relative_to(self.root).as_posix())
            archive.writestr(API_PREFIX + "package.json", json.dumps({"name": "@decky/api", "version": "1.1.3"}))
            for name in ("LICENSE", "README.md", "tsconfig.json", "src/index.ts", "dist/index.js"):
                archive.writestr(API_PREFIX + name, "fixture\n")
        return output

    def test_system_sqlite_linkage_is_required_before_replacing_artifact(self):
        self.sources()
        output = self.write('dist/previous.zip', b'last good artifact')
        metadata = json.loads((self.root / 'bin/backend.json').read_text())
        metadata['sqlite_linkage'] = 'bundled'
        self.write('bin/backend.json', json.dumps(metadata))
        with self.assertRaisesRegex(ValueError, 'production build'):
            self.files.package(output)
        self.assertEqual(output.read_bytes(), b'last good artifact')

    def test_real_linkage_failure_cannot_be_hidden_by_metadata(self):
        self.sources()
        output = self.write('dist/previous.zip', b'last good artifact')
        with patch('system_sqlite.validate_linkage', side_effect=ValueError('bundled SQLite')):
            with self.assertRaisesRegex(ValueError, 'bundled SQLite'):
                self.files.package(output)
        self.assertEqual(output.read_bytes(), b'last good artifact')

    def test_matching_sources_include_harness_but_exclude_owned_run_outputs(self):
        required = {'tests/browser/app.tsx', 'tests/browser/suite.ts', 'tests/browser/host.html',
                    'tests/browser/runner.html', 'tests/fixtures/isolation.py',
                    'tests/helpers/import_source.mjs', 'tests/coverage-thresholds.json', 'scripts/test.mjs'}
        unwanted = {'tests/test-results/failure.png', 'tests/.playwright/browser.py',
                    'tests/.venv-test/lib/dummy.py', 'tests/.coverage.fixture.json', 'tests/coverage/result.json'}
        for name in required | unwanted: self.write(name, 'fixture\n')
        self.sources(); self.files.validate_sources()
        actual = {path.relative_to(self.root).as_posix() for path in self.files.sources()}
        self.assertTrue((required | {'.coveragerc', 'requirements-test.txt', 'TESTING.md'}).issubset(actual))
        self.assertTrue(unwanted.isdisjoint(actual))
        self.assertFalse(any(path.relative_to(self.root).as_posix().startswith('tests/') for path in self.files.runtime()))

    def test_runtime_ignore_excludes_nested_tests_but_matching_sources_keep_them(self):
        test_inputs = {
            'tests/test_plugin.py', 'tests/browser/suite.ts', 'scripts/test.mjs',
            'py_modules/test_runtime.py', 'py_modules/helpers/session_test.py',
            'py_modules/tests/support.py', 'py_modules/__tests__/fixture.py',
            'py_modules/conftest.py', 'py_modules/helpers/state.spec.py',
            '.coveragerc', 'requirements-test.txt', 'TESTING.md',
        }
        for name in test_inputs: self.write(name, 'test input\n')
        self.write('py_modules/helpers/collector.py', 'pass\n')
        self.sources()
        output, source_output = self.files.package()
        with zipfile.ZipFile(output) as archive:
            runtime_names = {name.removeprefix('power-timeline/') for name in archive.namelist()}
            self.assertTrue(test_inputs.isdisjoint(runtime_names))
            self.assertNotIn('py_modules/helpers/collector.py', runtime_names)
        with zipfile.ZipFile(source_output) as archive:
            self.assertTrue(test_inputs.issubset(archive.namelist()))
        for name in test_inputs:
            self.assertTrue(self.files.excluded(name, runtime=True), name)
            self.assertFalse(self.files.excluded(name), name)

    def test_archives_keep_build_inputs_but_exclude_design_caches_and_old_packages(self):
        for name in ("src/front-projection.svg", "licenses/assets/steam-deck-oled-thermal.glb",
                     "src/assets/front-hardware.png", "src/debug.js.map", "src/component.tmp.ts", "py_modules/__pycache__/old.py",
                     "src/node_modules/unused/index.ts", "scripts/.pytest_cache/unused.py",
                     "tests/local.sqlite3", "scripts/server.log", "dist/power-timeline-old.zip"):
            self.write(name, "unwanted\n")
        self.sources()
        self.files.validate_sources()
        source_names = {p.relative_to(self.root).as_posix() for p in self.files.sources()}
        self.assertTrue({"src/index.tsx", "src/thermalField.json", "src/assets/front-hardware.webp",
                         "src/assets/front-hardware-lcd.webp", ".packageignore", "licenses/LGPL-2.1.txt"}.issubset(source_names))
        self.assertNotIn("src/front-projection.svg", source_names)
        self.assertNotIn("src/component.tmp.ts", source_names)
        self.assertNotIn("src/node_modules/unused/index.ts", source_names)
        self.assertNotIn("scripts/.pytest_cache/unused.py", source_names)
        output, source_output = self.files.package(ref="refs/tags/v1.2.3")
        with zipfile.ZipFile(output) as archive:
            names = set(archive.namelist())
            expected = {"plugin.json", "package.json", "main.py", "LICENSE", "bin/power-timeline-core", "bin/backend.json",
                        "dist/index.js", "dist/notices.json", "dist/front-hardware.webp", "dist/front-hardware-lcd.webp",
                        "dist/front-rotor.webp", "dist/front-fan-front.webp"}
            self.assertEqual(names, {"power-timeline/" + name for name in expected})
        self.assertEqual(source_output.name, "power-timeline-1.2.3-sources.zip")
        self.assertEqual(source_output.read_bytes(), (self.root / "dist/license-sources.zip").read_bytes())
        self.assertNotIn("src/assets/front-hardware.png", source_names)

    def test_fixture_and_stale_native_binaries_cannot_replace_last_good_artifact(self):
        import hashlib
        self.sources()
        output = self.write('dist/previous.zip', b'last good artifact')
        for binary in (b'\x7fELF\x02missing-kind', b'\x7fELF\x02POWER_TIMELINE_PRODUCTION_V1 POWER_TIMELINE_FIXTURE_ONLY_V1'):
            self.write('bin/power-timeline-core', binary).chmod(0o755)
            info = json.loads((self.root / 'bin/backend.json').read_text())
            info['sha256'] = hashlib.sha256(binary).hexdigest()
            self.write('bin/backend.json', json.dumps(info))
            with self.assertRaisesRegex(ValueError, 'production build'): self.files.package(output)
            self.assertEqual(output.read_bytes(), b'last good artifact')

    def test_sources_must_match_current_files_before_replacing_a_good_package(self):
        self.sources()
        self.write("src/index.tsx", "export default 2;\n")
        output = self.write("dist/previous.zip", b"last good artifact")
        with self.assertRaisesRegex(ValueError, "stale"):
            self.files.package(output)
        self.assertEqual(output.read_bytes(), b"last good artifact")

    def test_build_tag_must_match_package_version(self):
        self.sources()
        with self.assertRaisesRegex(ValueError, "does not match"):
            self.files.package(ref="refs/tags/v9.9.9")
        self.assertFalse((self.root / "dist/power-timeline-1.2.3.zip").exists())

    def test_excluding_a_required_runtime_image_fails_instead_of_silently_dropping_it(self):
        with (self.root / ".packageignore").open("a") as stream:
            stream.write("dist/front-hardware.webp\n")
        with self.assertRaisesRegex(ValueError, "required archive input is excluded"):
            PackageFiles(self.root).runtime()

    def test_unwanted_or_unsafe_nested_source_members_are_rejected(self):
        for name in ("licenses/assets/steam-deck-oled-thermal.glb", "../outside.py",
                     API_PREFIX + "dist/index.js.map", API_PREFIX + "src/extra.exe"):
            with self.subTest(name=name):
                output = self.sources()
                with zipfile.ZipFile(output, "a") as archive:
                    archive.writestr(name, "unwanted")
                with self.assertRaises(ValueError):
                    self.files.validate_sources()

    def test_duplicate_source_members_are_rejected(self):
        output = self.sources()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(output, "a") as archive:
                archive.writestr("main.py", "duplicate")
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.files.validate_sources()

    def test_required_decky_api_sources_cannot_be_omitted(self):
        self.sources()
        output = self.root / "dist/license-sources.zip"
        with zipfile.ZipFile(output) as archive:
            entries = [(i.filename, archive.read(i)) for i in archive.infolist()
                       if i.filename != API_PREFIX + "src/index.ts"]
        with zipfile.ZipFile(output, "w") as archive:
            for name, data in entries:
                archive.writestr(name, data)
        with self.assertRaisesRegex(ValueError, "Decky API rebuild inputs"):
            self.files.validate_sources()

    def test_missing_offline_license_text_blocks_packaging(self):
        self.sources()
        path = self.root / "dist/notices.json"
        data = json.loads(path.read_text())
        data["entries"] = []
        self.write("dist/notices.json", json.dumps(data))
        with self.assertRaisesRegex(ValueError, "missing license material"):
            self.files.package()

    def test_wrong_source_download_identity_blocks_packaging(self):
        self.sources()
        data = json.loads((self.root / "dist/notices.json").read_text())
        data["sourceArchive"]["url"] = "https://example.invalid/wrong.zip"
        self.write("dist/notices.json", json.dumps(data))
        with self.assertRaisesRegex(ValueError, "matching source artifact"):
            self.files.package()

    def test_external_and_inline_source_map_references_cannot_ship(self):
        self.sources()
        for target in ("index.js.map", "data:application/json;base64,e30="):
            with self.subTest(target=target):
                self.write("dist/index.js", "export default 1;\n//# sourceMappingURL=" + target + "\n")
                with self.assertRaisesRegex(ValueError, "source map reference"):
                    self.files.package()

    def test_dev_preview_bundle_is_blocked_from_release_packaging_unless_explicitly_allowed(self):
        self.sources()
        self.write("dist/index.js", 'export default "PT_DEV_PREVIEW_ENABLED_BUILD";\n')
        with self.assertRaisesRegex(ValueError, "dev preview enabled"):
            self.files.package()
        output, _sources = self.files.package(allow_dev_preview=True)
        self.assertTrue(output.is_file())

    def test_artifact_paths_cannot_overlap(self):
        self.sources()
        with self.assertRaisesRegex(ValueError, "paths must differ"):
            self.files.package(self.root / "dist/power-timeline-1.2.3-sources.zip")

    def test_cli_reports_the_exact_pair_and_validates_explicit_build_ref(self):
        for name in ("package-plugin.py", "package_files.py", "backend_build.py", "system_sqlite.py", "zig-cc.py"):
            self.write("scripts/" + name, (PROJECT / "scripts" / name).read_text())
        metadata = json.loads((self.root / 'bin/backend.json').read_text())
        metadata['source_sha256'] = fingerprint(self.root)
        self.write('bin/backend.json', json.dumps(metadata))
        self.sources()
        report = self.root / "outputs.txt"
        environment = dict(os.environ, BUILD_REF="refs/tags/v1.2.3", GITHUB_REF="refs/heads/main",
                           GITHUB_OUTPUT=str(report))
        # This CLI contract uses the same synthetic ELF as the in-process cases.
        command = [sys.executable, '-c', "import sys,runpy;sys.path.insert(0,'scripts');from unittest.mock import patch\nwith patch('system_sqlite.validate_linkage',return_value=['libsqlite3.so.0']):\n sys.argv=['scripts/package-plugin.py'];runpy.run_path('scripts/package-plugin.py',run_name='__main__')"]
        result = subprocess.run(command, cwd=self.root, env=environment, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        paths = dict(line.split("=", 1) for line in report.read_text().splitlines())
        self.assertEqual(set(paths), {"package_path", "source_path"})
        previous = {name: Path(path).read_bytes() for name, path in paths.items()}
        environment.update(BUILD_REF="refs/tags/v9.9.9", GITHUB_REF="refs/tags/v1.2.3")
        rejected = subprocess.run(command, cwd=self.root, env=environment, capture_output=True, text=True)
        self.assertNotEqual(rejected.returncode, 0)
        for name, path in paths.items():
            self.assertEqual(Path(path).read_bytes(), previous[name])

    def test_runtime_rebuild_comparison_checks_assets_and_notices_beyond_js(self):
        left, right = self.root / 'left.zip', self.root / 'right.zip'
        for file, asset in ((left, 'original'), (right, 'changed')):
            with zipfile.ZipFile(file, 'w') as archive:
                archive.writestr('power-timeline/dist/index.js', 'same bundle')
                archive.writestr('power-timeline/dist/front-hardware.webp', asset)
        a, b = archive_content_manifest(left), archive_content_manifest(right)
        self.assertEqual(a['power-timeline/dist/index.js'], b['power-timeline/dist/index.js'])
        self.assertNotEqual(a, b)

    def test_source_symlinks_cannot_copy_files_from_outside_project(self):
        outside = Path(self.temp.name) / "outside.ts"
        outside.write_text("private fixture")
        (self.root / "src/outside.ts").symlink_to(outside)
        with self.assertRaisesRegex(ValueError, "inside the project"):
            self.files.sources()

    def test_prerelease_versions_are_blocked_from_stable_update_manifest_and_cdn_mirrors(self):
        archive = self.root / "power-timeline-0.7.0-rc.1.zip"
        archive.write_bytes(b"synthetic-rc-zip")
        out_dir = self.root / "manifest-out"
        res = subprocess.run(
            [
                sys.executable,
                str(PROJECT / "scripts/build-release-manifest.py"),
                "--version",
                "0.7.0-rc.1",
                "--archive",
                str(archive),
                "--out-dir",
                str(out_dir),
            ],
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("pre-release version 0.7.0-rc.1", res.stderr)
        self.assertFalse((out_dir / "latest.json").exists())

        workflow_path = PROJECT / ".github/workflows/release.yml"
        if workflow_path.exists():
            workflow = workflow_path.read_text(encoding="utf-8")
            self.assertIn("--prerelease --latest=false", workflow)
            self.assertGreaterEqual(workflow.count("if: steps.meta.outputs.prerelease != 'true'"), 3)
        else:
            self.assertFalse((PROJECT / ".git").exists(), "git checkout must contain .github/workflows/release.yml")


if __name__ == "__main__":
    unittest.main()
