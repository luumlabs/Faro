# Tests run without a keychain, profile, network or signing permissions.
from datetime import datetime, timedelta
from hashlib import sha1
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from store_mac import BUNDLE, SEC, compare_payload, distribution_identity, entitlements


class SigningTests(unittest.TestCase):
    def setUp(self):
        self.team = "ABCDE12345"
        self.now = datetime(2026, 1, 1)
        cert = b"fixture only"
        self.digest = sha1(cert).hexdigest().upper()
        self.installer = f"3rd Party Mac Developer Installer: Fixture ({self.team})"
        self.ids = [(self.digest, f"Apple Distribution: Fixture ({self.team})"), ("F" * 40, self.installer)]
        self.profile = {
            "TeamIdentifier": [self.team], "Platform": ["OSX"], "DeveloperCertificates": [cert],
            "ExpirationDate": self.now + timedelta(days=1), "CreationDate": self.now - timedelta(days=1),
            "ApplicationIdentifierPrefix": [self.team],
            "Entitlements": {"com.apple.application-identifier": f"{self.team}.{BUNDLE}",
                             "com.apple.developer.team-identifier": self.team},
        }

    def test_matches_distribution_and_installer(self):
        self.assertEqual(distribution_identity(self.profile, self.ids, self.now), (self.team, self.digest, self.installer))

    def test_rejects_other_channels(self):
        for override in [{"Platform": ["iOS"]}, {"ProvisionsAllDevices": True}, {"ProvisionedDevices": []},
                         {"CreationDate": self.now + timedelta(minutes=1)}, {"ExpirationDate": self.now},
                         {"TeamIdentifier": ["ZZZZZ12345"]}, {"ApplicationIdentifierPrefix": ["ZZZZZ12345"]},
                         {"DeveloperCertificates": [b"other"]}, {"DeveloperCertificates": []}]:
            with self.subTest(override=override), self.assertRaises(ValueError):
                distribution_identity({**self.profile, **override}, self.ids, self.now)

    def test_rejects_debug_and_unrelated_apps(self):
        for override in [{"com.apple.application-identifier": f"{self.team}.{BUNDLE}.notices"},
                         {"com.apple.application-identifier": f"{self.team}.*"},
                         {"com.apple.developer.team-identifier": "ZZZZZ12345"},
                         {SEC + "get-task-allow": True}, {"get-task-allow": True}]:
            rights = {**self.profile["Entitlements"], **override}
            with self.subTest(override=override), self.assertRaises(ValueError):
                distribution_identity({**self.profile, "Entitlements": rights}, self.ids, self.now)

    def test_rejects_mismatched_and_ambiguous_identities(self):
        for keys in [self.ids[:1], self.ids[1:], self.ids * 2,
                     [self.ids[0], ("F" * 40, self.installer.replace(self.team, "ZZZZZ12345"))],
                     [(self.digest, f"Developer ID Application: Fixture ({self.team})"), self.ids[1]]]:
            with self.subTest(keys=keys), self.assertRaises(ValueError):
                distribution_identity(self.profile, keys, self.now)

    def test_archive_check_detects_changes_and_stays_inside_the_bundle(self):
        with tempfile.TemporaryDirectory() as tmp:
            left, right = (Path(tmp).resolve() / folder for folder in ("left", "right"))
            for root in (left, right):
                (root / "A").mkdir(parents=True)
                (root / "A/data").write_bytes(b"123")
                (root / "Current").symlink_to("A")
            compare_payload(left, right)
            (right / "A/data").write_bytes(b"124")
            with self.assertRaisesRegex(ValueError, "changed A/data"):
                compare_payload(left, right)
            (right / "A/data").write_bytes(b"123")
            (right / "A/data").chmod((left / "A/data").stat().st_mode ^ 0o100)
            with self.assertRaisesRegex(ValueError, "mode"):
                compare_payload(left, right)
            (right / "Current").unlink()
            (right / "Current").symlink_to("../left/A")
            with self.assertRaisesRegex(ValueError, "Escaping"):
                compare_payload(left, right)

    def test_preview_and_store_are_separate(self):
        preview = entitlements(self.team, BUNDLE + ".preview", False)
        store = entitlements(self.team, BUNDLE, True)
        self.assertNotIn("com.apple.application-identifier", preview)
        self.assertEqual(store["com.apple.application-identifier"], self.team + "." + BUNDLE)
        self.assertNotEqual(store[SEC + "application-groups"], preview[SEC + "application-groups"])
        for rights in (preview, store):
            self.assertTrue(rights[SEC + "app-sandbox"])
            self.assertNotIn(SEC + "automation.apple-events", rights)
            self.assertNotIn(SEC + "get-task-allow", rights)


if __name__ == "__main__":
    unittest.main()
