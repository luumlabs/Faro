"""Release checks against a miniature local repository with synthetic data."""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


CHECK = Path(__file__).with_name("check-index.py").resolve()
TOKEN = "ghp_" + "b" * 36


class PublicationTests(unittest.TestCase):
    def setUp(self):
        home = TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.path = Path(home.name)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.env.update(HOME=home.name, XDG_CONFIG_HOME=home.name, GIT_CONFIG_NOSYSTEM="1")
        self.git("init", "-q", "--template=")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@fixture.localdomain")
        self.file = self.path / "file"
        self.commit("test", "first")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.path, env=self.env)

    def commit(self, data, message):
        self.file.write_text(data)
        self.git("add", "--", self.file.name)
        self.git("commit", "-qm", message)

    def scan(self, *args, success=True):
        result = subprocess.run([sys.executable, str(CHECK), *args], cwd=self.path, env=self.env,
                                text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        self.assertEqual(result.returncode, 0 if success else 1, result.stdout)
        self.assertNotIn(TOKEN, result.stdout)
        self.assertNotIn("fixture@fixture.localdomain", result.stdout)
        return result.stdout

    def test_staged_and_deleted(self):
        self.file.write_text(TOKEN)
        self.git("add", "file")
        self.file.write_text("safe working tree")
        self.assertIn("possible embedded credential", self.scan(success=False))
        self.git("commit", "-qm", "second")
        self.commit("clean", "third")
        self.scan()
        report = self.scan("--history", success=False)
        self.assertIn("possible embedded credential", report)
        self.assertIn("Commits with local author or committer metadata: 3", report)

    def test_keys_that_github_refuses_a_push_for(self):
        for key in ("sk_live_" + "x" * 24, "rk_live_" + "x" * 24, "glpat-" + "x" * 20, "hf_" + "x" * 34, "xoxb-" + "1" * 24):
            self.file.write_text(key)
            self.git("add", "file")
            self.assertIn("possible embedded credential", self.scan(success=False), key[:6])
        # Written in pieces, as the tests do, it is no key.
        self.file.write_text("${'sk_live'}_51H${'x'.repeat(22)}")
        self.git("add", "file")
        self.scan()

    def test_reused_blob_under_different_name(self):
        self.git("mv", "file", ".env.production")
        self.git("commit", "-qm", "move")
        self.git("mv", ".env.production", "file")
        self.git("commit", "-qm", "restore")
        self.assertIn("environment file", self.scan("--history", success=False))

    def test_message_outside_the_current_branch(self):
        self.commit("clean", "fixture " + TOKEN)
        self.git("branch", "review")
        self.git("checkout", "-q", "--detach", "HEAD~1")
        self.scan()
        self.assertIn("possible embedded credential", self.scan("--history", success=False))

    def test_unstaged_edit_cannot_hide_a_staged_feed_change(self):
        package = self.path / "desktop/package.json"
        package.parent.mkdir()
        package.write_text('{"faro":{"updates":{"repo":"example/alternate"}}}')
        self.git("add", "--", "desktop/package.json")
        package.write_text('{"faro":{"updates":{"repo":"luumlabs/faro","repos":["luumlabs/faro"]}}}')
        self.assertIn("unexpected update source", self.scan(success=False))
        self.git("add", "--", "desktop/package.json")
        self.scan()

    def test_incomplete_history_is_reported(self):
        self.assertIn("Commits reviewed: 1.", self.scan("--history"))
        (self.path / ".git/shallow").write_bytes(self.git("rev-parse", "HEAD"))
        self.assertIn("shallow", self.scan("--history", success=False))

    def test_short_signing_key_and_provider_keys(self):
        # A PKCS#8 Ed25519 private key can have just 64 base64 characters.
        for value in ["-----BEGIN PRIVATE KEY-----\n" + "a" * 64 + "\n-----END PRIVATE KEY-----",
                      "sk-proj-" + "a" * 64, "sk-" + "b" * 32, "gsk_" + "c" * 40,
                      "AIza" + "d" * 35, "tskey-auth-" + "e" * 40]:
            self.file.write_text(value)
            self.git("add", "file")
            report = self.scan(success=False)
            self.assertIn("possible embedded credential", report)
            self.assertNotIn(value, report)

    def test_only_known_fixture_values_inside_tests_are_exempt(self):
        key = "gsk_" + "FAKEfakeFAKEfake0123456789abcdefABCDEFz37Q"
        fake = self.path / "server/test/example.test.ts"
        fake.parent.mkdir(parents=True)
        fake.write_text(key)
        self.git("add", "server")
        self.scan()
        fake.write_text(key + "\n" + key[:-1] + "a")
        self.git("add", "server")
        self.assertIn("possible embedded credential", self.scan(success=False))
        self.git("rm", "-qf", "server/test/example.test.ts")
        self.file.write_text(key)
        self.git("add", "file")
        self.assertIn("possible embedded credential", self.scan(success=False))

    def test_worktree_does_not_replace_the_index(self):
        self.file.write_text(TOKEN)
        self.scan()
        self.assertIn("possible embedded credential", self.scan("--worktree", success=False))
        self.git("add", "file")
        self.file.write_text("different working copy")
        self.assertIn("possible embedded credential", self.scan("--worktree", success=False))

    def test_new_deleted_and_ignored_files(self):
        other = self.path / "new file"
        other.write_text(TOKEN)
        self.assertIn("possible embedded credential", self.scan("--worktree", success=False))
        other.unlink()
        self.file.unlink()
        (self.path / ".gitignore").write_text("ignored/\n")
        hidden = self.path / "ignored"
        hidden.mkdir()
        (hidden / "local").write_text(TOKEN)
        other.symlink_to("ignored/local")
        self.scan("--worktree")
        other.unlink()
        other.symlink_to("/Users/" + "private-fixture/app")
        self.assertIn("personal home", self.scan("--worktree", success=False))

    def test_publication_material_and_local_state(self):
        for path in ["publicar/notes", "deploy/DISEÑO.md", "faro.sqlite3-wal", "test.db-journal",
                     "secrets.dev.json", "Signing.local.xcconfig", "push.p8", "local.provisionprofile"]:
            with self.subTest(path=path):
                item = self.path / path
                item.parent.mkdir(exist_ok=True)
                item.write_text("private")
                self.git("add", "-f", path)
                self.assertIn("local state", self.scan(success=False))
                self.git("rm", "-qf", path)

    def test_credentials_in_binary_file_and_missing_feed(self):
        self.file.write_bytes(b"\0" + TOKEN.encode() + b"\0")
        self.git("add", "file")
        self.assertIn("possible embedded credential", self.scan(success=False))
        self.git("restore", "--staged", "file")
        package = self.path / "desktop/package.json"
        package.parent.mkdir()
        package.write_text('{"faro":{"updates":{"repo":"luumlabs/faro","repos":["luumlabs/faro","example/alternate"]}}}')
        self.git("add", "desktop/package.json")
        self.assertIn("unexpected update source", self.scan(success=False))
        for value in ["{}", "{", "null", '{"faro":{"updates":[]}}']:
            package.write_text(value)
            self.git("add", "desktop/package.json")
            result = self.scan(success=False)
            self.assertIn("invalid update configuration", result)
            self.assertNotIn("Traceback", result)

    def test_historical_qr_fixture_is_scoped_to_the_literal_and_path(self):
        qr = self.path / "ui/test/base-sin-app.test.ts"
        qr.parent.mkdir(parents=True)
        literal = "dnsName: 'test" + ".ts.net'"
        qr.write_text(literal)
        self.git("add", ".")
        self.assertIn("personal network", self.scan(success=False))
        self.git("commit", "-qm", "old QR fixture")
        qr.write_text("dnsName: 'base.faro-qa.ts.net'")
        self.git("add", ".")
        self.git("commit", "-qm", "use QA fixture")
        self.scan("--history")
        qr.write_text(literal + "\n" + "host.test" + ".ts.net")
        self.git("add", ".")
        self.git("commit", "-qm", "unexpected host")
        self.git("rm", "-q", qr.relative_to(self.path))
        self.git("commit", "-qm", "remove host")
        self.assertIn("personal network", self.scan("--history", success=False))
        self.file.write_text(literal)
        self.git("add", "file")
        self.assertIn("personal network", self.scan(success=False))

    def test_private_names_and_unexpanded_markers(self):
        for data, reason in [("/Users/" + "private-fixture/Documents", "personal home"),
                             ("host.private-fixture" + ".ts.net", "personal network"),
                             ("@" * 2 + "VERSION" + "@" * 2, "release placeholder")]:
            with self.subTest(reason=reason):
                self.file.write_text(data)
                self.git("add", "file")
                result = self.scan(success=False)
                self.assertIn(reason, result)
                self.assertNotIn("private-fixture", result)
        self.file.write_bytes(b"PK\0" + b"@" * 2 + b"V" + b"@" * 2)
        self.git("add", "file")
        self.scan()
        self.file.write_text("https://first.example.ts.net /Users/ana/Faro")
        self.git("add", "file")
        self.scan()


if __name__ == "__main__":
    unittest.main()
