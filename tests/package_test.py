"""Release checks. Run after npm run check with python -B tests/package_test.py."""
from pathlib import Path
import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


def load_packager(root):
    spec = importlib.util.spec_from_file_location("pack", root / "tools/package.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


pack = load_packager(ROOT)


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="persona-pack-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def command(self, *args):
        return subprocess.run(args, cwd=self.root, capture_output=True, encoding="utf8", errors="replace")

    def copy_project(self):
        for name in pack.FULL:
            target = self.root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, target)
        shutil.copytree(ROOT / "node_modules/typescript", self.root / "node_modules/typescript")

    def test_payloads_are_distinct(self):
        self.assertEqual(set(pack.RUNTIME) & set(pack.SOURCE), set(pack.COMMON))
        self.assertTrue({"locales/index.json", "locales/en.json", "locales/zh-cn.json"} <= set(pack.COMMON))
        self.assertIn("tests/labels.test.mjs", pack.SOURCE)
        self.assertIn("dist/worker.js", pack.RUNTIME)
        self.assertIn("src/worker.ts", pack.SOURCE)
        self.assertIn("src/saves.ts", pack.SOURCE)
        self.assertIn("dist/saves.js", pack.RUNTIME)
        self.assertFalse(any(n.startswith("dist/") for n in pack.SOURCE))
        self.assertFalse(any(n.startswith(("src/", "tests/", "tools/", "package")) for n in pack.RUNTIME))

    def test_locale_check_runs_without_node_and_ships_only_registered_files(self):
        folder = self.root / "locales"
        folder.mkdir()
        (self.root / "tools").mkdir()
        shutil.copyfile(ROOT / "tools/package.py", self.root / "tools/package.py")
        rows = [{"id": "en", "name": "English"}, {"id": "zh-cn", "name": "简体中文"},
                {"id": "fr-ca", "name": "Français"}]
        (folder / "index.json").write_bytes(json.dumps(rows).encode())
        for locale in ("en", "zh-cn"):
            (folder / (locale + ".json")).write_bytes(b'{"a":"A","b":"B"}')
        (folder / "draft.json").write_bytes(b"unregistered")
        check = (sys.executable, "-B", "tools/package.py", "--check-locales")
        self.assertNotEqual(self.command(*check).returncode, 0)
        (folder / "fr-ca.json").write_bytes(b'{"a":"A"}')
        result = self.command(*check)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("locales/fr-ca.json: 1/2", result.stdout)
        self.assertFalse((self.root / "releases").exists())
        custom = load_packager(self.root)
        self.assertIn("locales/fr-ca.json", set(custom.SOURCE) & set(custom.RUNTIME))
        self.assertNotIn("locales/draft.json", custom.FULL)
        (folder / "fr-ca.json").write_bytes(b" " * (pack.MAX_LOCALE_BYTES + 1))
        self.assertIn("exceeds 256 KiB", self.command(*check).stderr)

    def test_locale_registry_rejects_invalid_entries(self):
        rows = [{"id": "en", "name": "English"}, {"id": "zh-cn", "name": "简体中文"}]
        for code in ("../en", "en/xx", "en\\xx", "EN", "en", "auto", "aux", "prn", "con", "nul", "xx-aa" * 9):
            with self.subTest(code=code), self.assertRaises(ValueError):
                pack.locale_paths(json.dumps([*rows, {"id": code, "name": "X"}]).encode())
        for entry in (None, {"id": "fr"}, {"id": "fr", "name": " "}, {"id": "fr", "name": "🐾" * 33}):
            with self.subTest(entry=entry), self.assertRaises(ValueError):
                pack.locale_paths(json.dumps([*rows, entry]).encode())
        with self.assertRaisesRegex(ValueError, "must include"):
            pack.locale_paths(json.dumps(rows[:1]).encode())

    def test_locale_checker_reports_missing_keys_bad_values_and_placeholders(self):
        files = {name: (ROOT / name).read_bytes() for name in pack.LOCALES}
        path = "locales/zh-cn.json"
        chinese = json.loads(files[path])
        english = json.loads(files["locales/en.json"])
        key = next(iter(english))
        for value, issue in (({k: v for k, v in chinese.items() if k != key}, "missing"),
                             ({**chinese, "typo": "Text"}, "unknown translation"),
                             ({**chinese, key: " "}, "non-empty string"),
                             ({**chinese, key: {"nested": "text"}}, "non-empty string"),
                             ({**chinese, key: english[key] + " {{user}}"}, "placeholders")):
            with self.subTest(issue=issue), self.assertRaisesRegex(ValueError, issue):
                pack.check_locales({**files, path: json.dumps(value).encode()})
        with self.assertRaisesRegex(ValueError, "Duplicate key"):
            pack.check_locales({**files, path: b'{"a":"A","a":"B"}'})

    def test_source_collision_writes_neither_archive(self):
        old, new = self.root / "source.zip", self.root / "install.zip"
        old.write_bytes(b"previous")
        with self.assertRaisesRegex(ValueError, "already exists"):
            pack.write_pair({new: b"install", old: b"source"})
        self.assertFalse(new.exists())
        self.assertEqual(old.read_bytes(), b"previous")

    def test_missing_side_effect_import_is_detected(self):
        (self.root / "dist").mkdir()
        (self.root / "manifest.json").write_text('{"js":"dist/main.js"}')
        main = self.root / "dist/main.js"
        check = ("node", str(ROOT / "tools/check-modules.mjs"), str(self.root))
        main.write_text("console.log('import');")
        self.assertEqual(self.command(*check).returncode, 0)
        main.write_text("import './register.js';")
        result = self.command(*check)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("dist/register.js", result.stderr)

    def test_only_host_can_dynamically_load_the_two_native_modules(self):
        (self.root / "dist").mkdir()
        (self.root / "manifest.json").write_text('{"js":"dist/main.js"}')
        main, host = self.root / "dist/main.js", self.root / "dist/host.js"
        check = ("node", str(ROOT / "tools/check-modules.mjs"), str(self.root))
        main.write_text("import './host.js';")
        host.write_text("import('/script.js'); import('/scripts/personas.js');")
        self.assertEqual(self.command(*check).returncode, 0)
        for path in ("/script.js", "/scripts/personas.js"):
            main.write_text(f"import './host.js'; import('{path}');")
            self.assertNotEqual(self.command(*check).returncode, 0)
        main.write_text("import './host.js';")
        for bad in ("import '/script.js';", "import('/other.js');", "import(path);", "import('/Script.js');",
                    "import '/scripts/personas.js';", "import('/scripts/Personas.js');", "import('/scripts/personas.js?x');"):
            host.write_text(bad)
            self.assertNotEqual(self.command(*check).returncode, 0, bad)

    def test_locale_url_exception_is_limited_to_the_translation_module(self):
        (self.root / "dist").mkdir()
        (self.root / "manifest.json").write_text('{"js":"dist/main.js"}')
        check = ("node", str(ROOT / "tools/check-modules.mjs"), str(self.root))
        main, labels = self.root / "dist/main.js", self.root / "dist/labels.js"
        directory = "new URL('../locales/', import.meta.url);"
        main.write_text(directory)
        self.assertNotEqual(self.command(*check).returncode, 0)
        main.write_text("import './labels.js';")
        labels.write_text(directory)
        self.assertEqual(self.command(*check).returncode, 0)
        labels.write_text("new URL('../other/', import.meta.url);")
        self.assertNotEqual(self.command(*check).returncode, 0)

    def test_compilation_cannot_rely_on_unshipped_declarations(self):
        self.copy_project()
        (self.root / "src/extra.d.ts").write_text("type ExtraAlias = HTMLButtonElement;")
        main = self.root / "src/main.ts"
        main.write_bytes(main.read_bytes() + b"\nexport type LocalOnly = ExtraAlias;\n")
        local = self.command("node", "node_modules/typescript/bin/tsc", "--noEmit")
        self.assertEqual(local.returncode, 0, local.stdout)
        result = self.command(sys.executable, "-B", "tools/package.py")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ExtraAlias", result.stdout)
        self.assertFalse((self.root / "releases").exists())

    def test_license_header_and_root_package_must_agree(self):
        self.copy_project()
        module = load_packager(self.root)
        license_file = self.root / "LICENSE"
        original = license_file.read_bytes()
        for changed in (b"MIT License", original.replace(b"MITNC-1.0", b"MITNC-1.1"),
                        original.replace(b"LicenseRef-MITNC-1.0", b"LicenseRef-MITNC-1.01")):
            license_file.write_bytes(changed)
            with self.assertRaisesRegex(ValueError, "License mismatch"):
                module.gather()
        license_file.write_bytes(original)
        lock = self.root / "package-lock.json"
        data = json.loads(lock.read_bytes())
        data["packages"][""]["license"] = "MIT"
        lock.write_text(json.dumps(data), encoding="utf8")
        with self.assertRaisesRegex(ValueError, "Package metadata"):
            module.gather()

    def test_mismatched_compiler_lock_is_rejected(self):
        self.copy_project()
        lock = self.root / "package-lock.json"
        data = json.loads(lock.read_bytes())
        data["packages"]["node_modules/typescript"]["version"] = "0.0.0"
        lock.write_text(json.dumps(data))
        result = self.command(sys.executable, "-B", "tools/package.py")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("TypeScript versions differ", result.stderr)

    def test_mismatched_minifier_lock_is_rejected(self):
        self.copy_project()
        lock = self.root / "package-lock.json"
        data = json.loads(lock.read_bytes())
        data["packages"]["node_modules/terser"]["version"] = "0.0.0"
        lock.write_text(json.dumps(data))
        result = self.command(sys.executable, "-B", "tools/package.py")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Terser versions differ", result.stderr)
        self.assertFalse((self.root / "releases").exists())

    def test_compact_modules_leave_development_output_intact(self):
        dev = {p: (ROOT / p).read_bytes() for p in pack.SCRIPT_NAMES}
        _, release = pack.gather()
        self.assertLess(sum(len(release[p]) for p in dev), sum(map(len, dev.values())))
        self.assertEqual(dev, {p: (ROOT / p).read_bytes() for p in dev})
        for name in pack.SOURCE:
            self.assertEqual(release[name], (ROOT / name).read_bytes(), name)

    def test_rehearsal_refuses_an_unrelated_directory(self):
        repo = self.root / "other.git"
        repo.mkdir()
        with self.assertRaisesRegex(ValueError, "outside this tool"):
            pack.stage_git(repo, "1.0.0", {})
        self.assertEqual(list(repo.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
