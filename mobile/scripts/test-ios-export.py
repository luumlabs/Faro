import copy
from datetime import datetime, timedelta
import hashlib
import plistlib
import runpy
import shutil
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

checks = runpy.run_path(str(Path(__file__).with_name('verify-ios-export.py')))
verify = checks['verify_targets']
resources = checks['verify_resources']


class ExportTests(unittest.TestCase):
    def setUp(self):
        group = 'TEAM.com.faro.shared'
        info = dict(CFBundleIdentifier='com.example.faro', CFBundleShortVersionString='1.0',
                    CFBundleVersion='27', FaroDistribution='app-store', UIDeviceFamily=[1, 2],
                    FaroKeychainGroup=group, FaroApsEnvironment='production')
        rights = {'keychain-access-groups': [group], 'com.apple.developer.team-identifier': 'TEAM',
                  'application-identifier': 'TEAM.com.example.faro', 'aps-environment': 'production',
                  'com.apple.developer.usernotifications.time-sensitive': True}
        self.pair = [(info, rights), (dict(info, CFBundleIdentifier='com.example.faro.notices'),
                     {**rights, 'application-identifier': 'TEAM.com.example.faro.notices'})]

    def setUpProfiles(self):
        self.now = datetime(2026, 11, 3)
        self.profiles = []
        for _, rights in self.pair:
            rights.update({'beta-reports-active': True, 'get-task-allow': False})
            self.profiles.append(dict(
                TeamIdentifier=['TEAM'], ApplicationIdentifierPrefix=['TEAM'], Platform=['iOS'],
                CreationDate=self.now - timedelta(days=1), ExpirationDate=self.now + timedelta(days=1),
                DeveloperCertificates=[b'leaf'],
                Entitlements={**rights, 'keychain-access-groups': ['TEAM.*', 'com.apple.token']},
            ))

    def validate(self, index=0):
        return checks['profile_requirement'](self.profiles[index], self.pair[index][1], self.now)

    def test_certificate_is_bound_to_each_profile_and_can_use_a_distinct_app_prefix(self):
        self.setUpProfiles()
        self.profiles[1]['DeveloperCertificates'] = [b'extension']
        for i, cert in enumerate((b'leaf', b'extension')):
            signed = self.pair[i][1]
            allowed = self.profiles[i]['Entitlements']
            self.profiles[i]['ApplicationIdentifierPrefix'] = ['OLD']
            allowed['application-identifier'] = signed['application-identifier'] = signed['application-identifier'].replace('TEAM.', 'OLD.')
            signed['keychain-access-groups'] = ['OLD.com.faro.shared']
            allowed['keychain-access-groups'] = ['OLD.*'] if not i else ['OLD.com.faro.shared']
            requirement = self.validate(i)
            self.assertIn('anchor apple generic', requirement)
            self.assertIn('certificate leaf = H"' + hashlib.sha1(cert).hexdigest() + '"', requirement)

    def test_rejects_development_enterprise_stale_and_unrelated_profiles(self):
        for key, value in [('ProvisionedDevices', []), ('ProvisionsAllDevices', True),
                           ('Platform', ['OSX']), ('TeamIdentifier', ['OTHER']),
                           ('ApplicationIdentifierPrefix', ['OTHER']), ('DeveloperCertificates', []),
                           ('DeveloperCertificates', [b'']), ('DeveloperCertificates', ['not DER']),
                           ('ExpirationDate', datetime(2026, 11, 3)), ('CreationDate', datetime(2026, 11, 4))]:
            with self.subTest(key=key, value=value):
                self.setUpProfiles()
                self.profiles[1][key] = value
                with self.assertRaises(ValueError):
                    self.validate(1)

    def test_rejects_swapped_profiles_and_unapproved_capabilities(self):
        self.setUpProfiles()
        self.profiles.reverse()
        with self.assertRaises(ValueError):
            self.validate()
        for key, value in [('get-task-allow', True), ('beta-reports-active', False),
                           ('aps-environment', 'development'), ('application-identifier', 'TEAM.*'),
                           ('keychain-access-groups', ['OTHER.*']), ('keychain-access-groups', ['TEAM.com.faro.shared.extra']),
                           ('com.apple.developer.usernotifications.time-sensitive', False)]:
            with self.subTest(key=key):
                self.setUpProfiles()
                self.profiles[0]['Entitlements'][key] = value
                with self.assertRaises(ValueError):
                    self.validate()
        self.setUpProfiles()
        self.pair[0][1]['keychain-access-groups'].append('OTHER.secret')
        with self.assertRaises(ValueError):
            self.validate()

    def test_only_a_regular_embedded_profile_can_authorize_the_app_and_nested_code(self):
        self.setUpProfiles()
        profile = self.profiles[0]
        profile.update(CreationDate=datetime(2020, 1, 1), ExpirationDate=datetime(2120, 1, 1))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            app = root / 'App.app'
            framework = app / 'Frameworks' / 'Example.framework'
            framework.mkdir(parents=True)
            library = app / 'Frameworks' / 'libExample.dylib'
            library.touch()
            path = app / 'embedded.mobileprovision'
            other = root / 'unrelated'
            other.touch()
            rights = self.pair[0][1]
            with self.assertRaisesRegex(ValueError, 'Missing embedded'):
                checks['verify_distribution'](app, rights)
            path.symlink_to(other)
            with self.assertRaisesRegex(ValueError, 'Missing embedded'):
                checks['verify_distribution'](app, rights)
            path.unlink()
            path.touch()
            with patch('subprocess.check_output', return_value=plistlib.dumps(profile)) as decode, \
                    patch('subprocess.run') as run:
                checks['verify_distribution'](app, rights)
            decode.assert_called_once_with(['security', 'cms', '-D', '-i', str(path)])
            verified = set()
            for invocation in run.call_args_list:
                command, = invocation.args
                self.assertEqual(command[:-1], ['codesign', '--verify', '--strict', '-R=' + self.validate()])
                self.assertTrue(invocation.kwargs['check'])
                verified.add(Path(command[-1]))
            self.assertEqual(verified, {app, framework, library})

    def test_export_rejects_local_build_paths_in_both_executables(self):
        with tempfile.TemporaryDirectory() as tmp:
            for target in ('App.app', 'FaroNoticesService.appex'):
                bundle = Path(tmp) / target
                bundle.mkdir()
                info = {'CFBundleExecutable': bundle.stem}
                binary = bundle / bundle.stem
                binary.write_bytes(b'\0/System/Library/Frameworks/Foundation.framework\0')
                checks['verify_executable'](bundle, info)
                source = Path('/', 'Users', 'Test Developer', 'build', 'NotificationService.o')
                binary.write_bytes(b'\0' + str(source).encode() + b'\0')
                with self.assertRaisesRegex(ValueError, 'Local build path'):
                    checks['verify_executable'](bundle, info)
                with self.assertRaisesRegex(ValueError, 'Invalid executable name'):
                    checks['verify_executable'](bundle, {'CFBundleExecutable': '../other'})

    def test_matching_export(self):
        verify(self.pair, 'com.example.faro', 'TEAM', '27')

    def test_rejects_missing_or_extra_targets(self):
        for targets in [self.pair[:1], self.pair + self.pair]:
            with self.assertRaisesRegex(ValueError, 'notification extension'):
                verify(targets, 'com.example.faro', 'TEAM', '27')

    def test_inconsistent_or_development_export(self):
        for target, data, key, bad in [
            (0, 0, 'UIDeviceFamily', [1]), (0, 0, 'FaroDistribution', 'github'),
            (1, 0, 'CFBundleVersion', '28'), (1, 0, 'CFBundleShortVersionString', '2.0'),
            (1, 0, 'CFBundleIdentifier', 'com.example.faro'), (1, 0, 'FaroKeychainGroup', ''),
            (1, 1, 'keychain-access-groups', []), (1, 1, 'get-task-allow', True),
            (1, 1, 'application-identifier', 'TEAM.com.example.faro'),
            (0, 1, 'com.apple.developer.team-identifier', 'OTHER'),
            (0, 1, 'aps-environment', 'development'), (0, 0, 'FaroApsEnvironment', 'development'),
            (0, 1, 'com.apple.developer.usernotifications.time-sensitive', False),
        ]:
            with self.subTest(key=key):
                pair = copy.deepcopy(self.pair)
                pair[target][data][key] = bad
                with self.assertRaises(ValueError):
                    verify(pair, 'com.example.faro', 'TEAM', '27')


class ResourceTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.ui = self.root / 'ui/dist'
        self.synced = self.root / 'mobile/ios/App/App'
        self.app = self.root / 'App.app'
        self.ui.mkdir(parents=True)
        (self.ui / 'assets').mkdir()
        for f in ('index.html', 'assets/app.js', 'assets/chat.css', 'faro-beacon-light.webp', 'faro-beacon-dark.webp'):
            (self.ui / f).write_bytes(b'compiled')
        shutil.copytree(self.ui, self.synced / 'public')
        for f in ('cordova.js', 'cordova_plugins.js', 'THIRD_PARTY_LICENSES-ios.md'):
            (self.synced / 'public' / f).write_bytes(b'licenses' if f.endswith('.md') else b'')
        (self.synced / 'capacitor.config.json').write_text('{}')
        self.privacy = self.synced / 'PrivacyInfo.xcprivacy'
        self.privacy.write_bytes(plistlib.dumps({'NSPrivacyTracking': False}))
        shutil.copytree(self.synced, self.app)
        self.tunnel = self.app / 'Frameworks/TailscaleKit.framework/PrivacyInfo.xcprivacy'
        self.tunnel.parent.mkdir(parents=True)
        self.tunnel.write_bytes(plistlib.dumps({'NSPrivacyTracking': False}, fmt=plistlib.FMT_BINARY))
        native = self.root / 'native/ios'
        native.mkdir(parents=True)
        shutil.copyfile(self.privacy, native / 'TailscaleKit.PrivacyInfo.xcprivacy')

    def test_accepts_matching_file_contents_and_equivalent_binary_manifests(self):
        resources(self.app, self.root)

    def test_export_contains_exactly_the_expected_extension(self):
        find = checks['notification_service']
        with self.assertRaisesRegex(ValueError, 'notification extension'):
            find(self.app)
        extension = self.app / 'PlugIns/FaroNoticesService.appex'
        extension.mkdir(parents=True)
        self.assertEqual(find(self.app), extension)
        (self.app / 'PlugIns/Other.appex').mkdir()
        with self.assertRaisesRegex(ValueError, 'notification extension'):
            find(self.app)

    def test_rejects_same_name_new_content_at_any_step(self):
        for f in [self.ui / 'assets/app.js', self.synced / 'public/assets/chat.css',
                  self.app / 'public/assets/app.js', self.app / 'public/THIRD_PARTY_LICENSES-ios.md',
                  self.app / 'capacitor.config.json']:
            with self.subTest(file=f):
                data = f.read_bytes()
                f.write_bytes(b'x' * len(data))
                with self.assertRaises(ValueError):
                    resources(self.app, self.root)
                f.write_bytes(data)

    def test_rejects_stale_sync_even_when_archive_matches_it(self):
        for folder in (self.app, self.synced):
            (folder / 'public/index.html').write_bytes(b'old')
        with self.assertRaisesRegex(ValueError, 'Capacitor web content'):
            resources(self.app, self.root)

    def test_rejects_leftovers_missing_files_and_links(self):
        for folder in (self.app, self.synced):
            path = folder / 'public/assets/stale.js'
            path.write_text('old')
            with self.assertRaisesRegex(ValueError, 'file list'):
                resources(self.app, self.root)
            path.unlink()
        script = self.app / 'public/assets/app.js'
        script.unlink()
        with self.assertRaisesRegex(ValueError, 'file list'):
            resources(self.app, self.root)
        script.symlink_to(self.ui / 'assets/app.js')
        with self.assertRaisesRegex(ValueError, 'link'):
            resources(self.app, self.root)

    def test_rejects_missing_or_changed_privacy_declarations(self):
        for path in (self.app / 'PrivacyInfo.xcprivacy', self.tunnel):
            data = path.read_bytes()
            path.write_bytes(plistlib.dumps({'NSPrivacyTracking': False, 'NSPrivacyTrackingDomains': ['test.invalid']}))
            with self.assertRaisesRegex(ValueError, 'privacy manifest'):
                resources(self.app, self.root)
            path.unlink()
            with self.assertRaises(FileNotFoundError):
                resources(self.app, self.root)
            path.write_bytes(data)
        for path in (self.privacy, self.app / 'PrivacyInfo.xcprivacy'):
            path.write_bytes(plistlib.dumps({'NSPrivacyTracking': True}))
        with self.assertRaisesRegex(ValueError, 'tracking declaration'):
            resources(self.app, self.root)


if __name__ == '__main__':
    unittest.main()
