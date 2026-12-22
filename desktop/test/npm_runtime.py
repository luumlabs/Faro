"""Offline regression tests for the connector CLI used on macOS and Linux."""
import base64
import hashlib
import io
import json
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest

DESKTOP = Path(__file__).resolve().parents[1]
RUNTIME = DESKTOP / "npm-runtime"
bundle = runpy.run_path(str(DESKTOP / "scripts/bundle-npm.py"))


class ConnectorRuntime(unittest.TestCase):
    def setUp(self):
        self.recipe = bundle["read_json"](RUNTIME / "package.json")
        self.lock = bundle["read_json"](RUNTIME / "package-lock.json")
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_lock_contains_one_reviewed_version_including_nested_dependencies(self):
        expected = bundle["checked_versions"](self.recipe, self.lock)
        for name in ("tar", "minimatch", "glob", "node-gyp"):
            self.assertEqual(self.recipe["overrides"][name], "$" + name)
            self.assertEqual({v for n, v in expected.values() if n == name}, {self.recipe["dependencies"][name]})

    def test_reintroduced_private_or_old_nested_dependency_fails(self):
        entry = dict(self.lock["packages"]["node_modules/tar"])
        self.lock["packages"]["node_modules/pacote/node_modules/tar"] = entry
        entry["inBundle"] = True
        with self.assertRaisesRegex(ValueError, "Unverified"):
            bundle["checked_versions"](self.recipe, self.lock)
        del entry["inBundle"]
        entry["version"] = "7.5.22"
        with self.assertRaisesRegex(ValueError, "nested version"):
            bundle["checked_versions"](self.recipe, self.lock)

    def test_digest_checked_before_unpacking_and_private_tree_skipped(self):
        source = self.root / "fixture.tgz"
        cli = self.root / "cli"
        package = {"name": "npm", "version": self.recipe["npmCli"]["version"],
                   "dependencies": dict.fromkeys([*self.recipe["dependencies"], "init-package-json"], "*"),
                   "bundleDependencies": [*self.recipe["dependencies"], "init-package-json"]}
        with tarfile.open(source, "w:gz") as archive:
            for name, data in (("package/package.json", json.dumps(package).encode()),
                               ("package/node_modules/tar/package.json", b"{}")):
                member = tarfile.TarInfo(name)
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data))
        with self.assertRaisesRegex(ValueError, "integrity"):
            bundle["install_source"](source, cli, self.recipe)
        self.assertFalse(cli.exists())
        digest = hashlib.sha512(source.read_bytes()).digest()
        self.recipe["npmCli"]["integrity"] = "sha512-" + base64.b64encode(digest).decode()
        bundle["install_source"](source, cli, self.recipe)
        self.assertFalse((cli / "node_modules").exists())
        result = bundle["read_json"](cli / "package.json")
        self.assertEqual(result["dependencies"], self.recipe["dependencies"])
        self.assertNotIn("init-package-json", result["bundleDependencies"])

    def test_no_template_evaluator_even_in_nested_modules(self):
        entry = dict(self.lock["packages"]["node_modules/tar"])
        for name in ("init-package-json", "promzard"):
            nested = f"node_modules/other/node_modules/{name}"
            self.lock["packages"][nested] = entry
            with self.assertRaisesRegex(ValueError, "template dependency"):
                bundle["checked_versions"](self.recipe, self.lock)
            del self.lock["packages"][nested]

    def test_missing_extra_and_wrong_modules_fail(self):
        path = "node_modules/@example/test"
        expected = {path: ("@example/test", "1.0.0")}
        with self.assertRaisesRegex(ValueError, "Missing"):
            bundle["verify_modules"](self.root, expected)
        manifest = self.root / path / "package.json"
        manifest.parent.mkdir(parents=True)
        manifest.write_text('{"name":"@example/test","version":"1.0.0"}')
        bundle["verify_modules"](self.root, expected)
        with self.assertRaisesRegex(ValueError, "Unreviewed"):
            bundle["verify_modules"](self.root, {})
        manifest.write_text('{"name":"@example/test","version":"0.9.0"}')
        with self.assertRaisesRegex(ValueError, "Unreviewed"):
            bundle["verify_modules"](self.root, expected)


if __name__ == "__main__":
    unittest.main()
