"""Inspect Xcode's exported App Store package locally, after distribution re-signing."""
from datetime import datetime, timezone
import hashlib
import plistlib
import re
from pathlib import Path
import subprocess
import sys
import tempfile


def require(condition, label):
    if not condition:
        raise ValueError(label)


ROOT = Path(__file__).resolve().parents[2]
GENERATED = {'cordova.js', 'cordova_plugins.js', 'THIRD_PARTY_LICENSES-ios.md'}


def web_files(folder):
    require(folder.is_dir() and not folder.is_symlink(), 'Missing web directory')
    data = {}
    for entry in folder.rglob('*'):
        require(not entry.is_symlink(), 'Unexpected link in web resources')
        if not entry.is_dir():
            require(entry.is_file(), 'Unexpected entry in web resources')
            data[entry.relative_to(folder).as_posix()] = entry.read_bytes()
    return data


def verify_resources(app, root=ROOT):
    # Compare all three stages. A stale Capacitor sync can otherwise match a stale
    # archive, even with fresh build numbers, valid signatures and a working index.
    synced = root / 'mobile/ios/App/App'
    ui = web_files(root / 'ui/dist')
    for file in ('index.html', 'faro-beacon-light.webp', 'faro-beacon-dark.webp'):
        require(ui.get(file), 'Missing web resource ' + file)
    public = web_files(synced / 'public')
    require(public.get('THIRD_PARTY_LICENSES-ios.md'), 'Missing iOS licenses')
    require(not (ui.keys() & GENERATED) and public.keys() == ui.keys() | GENERATED,
            'Capacitor web file list differs from the interface build')
    require(all(public[name] == contents for name, contents in ui.items()),
            'Capacitor web content differs from the interface build')
    packaged = web_files(app / 'public')
    require(packaged.keys() == public.keys(), 'Packaged web file list differs from Capacitor')
    require(packaged == public, 'Packaged web content differs from Capacitor')
    config = 'capacitor.config.json'
    require((app / config).read_bytes() == (synced / config).read_bytes(), 'Unexpected Capacitor configuration')
    for location, source in [('PrivacyInfo.xcprivacy', synced / 'PrivacyInfo.xcprivacy'),
                             ('Frameworks/TailscaleKit.framework/PrivacyInfo.xcprivacy',
                              root / 'native/ios/TailscaleKit.PrivacyInfo.xcprivacy')]:
        manifest = plistlib.loads((app / location).read_bytes())
        require(manifest == plistlib.loads(source.read_bytes()), 'Unexpected privacy manifest at ' + location)
        require(manifest.get('NSPrivacyTracking') is False, 'Missing or unexpected tracking declaration')


def verify_targets(targets, bundle_id, team, build):
    require(len(targets) == 2, 'Expected both the app and its notification extension')
    app = targets[0][0]
    group = app.get('FaroKeychainGroup')
    require(group and group.endswith('.com.faro.shared'), 'Missing Faro keychain group')
    version = app.get('CFBundleShortVersionString')
    require(version, 'Missing marketing version')
    for (info, rights), suffix in zip(targets, ('', '.notices')):
        identifier = bundle_id + suffix
        require(info['CFBundleIdentifier'] == identifier, 'Unexpected bundle identifier')
        require(info.get('FaroDistribution') == 'app-store', 'Unexpected distribution channel')
        require(info.get('CFBundleVersion') == build, 'Unexpected build number')
        require(info.get('CFBundleShortVersionString') == version, 'Mismatched marketing versions')
        require(info.get('FaroKeychainGroup') == group and group in rights.get('keychain-access-groups', []),
                'Keychain group is not shared with the notification extension')
        require(rights.get('com.apple.developer.team-identifier') == team, 'Wrong signing team')
        require(rights.get('application-identifier', '').partition('.')[2] == identifier, 'Wrong signed identifier')
        require(not rights.get('get-task-allow'), 'Development entitlement in distribution package')
    require({1, 2}.issubset(app['UIDeviceFamily']), 'Missing iPhone or iPad support')
    require(app.get('FaroApsEnvironment') == 'production' and targets[0][1].get('aps-environment') == 'production',
            'Production push entitlement does not match the app configuration')
    require(targets[0][1].get('com.apple.developer.usernotifications.time-sensitive') is True,
            'Time-sensitive notification entitlement missing')


def profile_requirement(profile, rights, now):
    """Check the pre-upload iOS profile, then bind codesign to its distribution certificate."""
    platforms = profile.get('Platform')
    require(isinstance(platforms, list) and 'iOS' in platforms, 'Expected an iOS profile')
    require('ProvisionedDevices' not in profile and not profile.get('ProvisionsAllDevices'),
            'Expected an App Store distribution profile')
    start, end = profile.get('CreationDate'), profile.get('ExpirationDate')
    require(isinstance(start, datetime) and isinstance(end, datetime) and start <= now < end,
            'Profile is expired or not yet valid')
    allowed = profile.get('Entitlements', {})
    require(allowed.get('get-task-allow') is False, 'Profile allows development debugging')
    teams = profile.get('TeamIdentifier')
    require(isinstance(teams, list) and rights['com.apple.developer.team-identifier'] in teams,
            'Provisioning profile team mismatch')
    # Older App IDs can have a prefix distinct from the Team ID.
    prefix = rights['application-identifier'].partition('.')[0]
    prefixes = profile.get('ApplicationIdentifierPrefix')
    require(isinstance(prefixes, list) and prefix in prefixes, 'Profile App ID prefix mismatch')
    for key, value in rights.items():
        if key == 'keychain-access-groups':
            groups = allowed.get(key, [])
            require(isinstance(groups, list) and isinstance(value, list) and
                    all(group in groups or (prefix + '.*' in groups and group.startswith(prefix + '.'))
                        for group in value), 'Profile does not allow the signed Keychain groups')
        else:
            require(key in allowed and allowed[key] == value, 'Profile does not authorize ' + key)

    # codesign requirements use the SHA-1 fingerprint of the DER certificate.
    certs = profile.get('DeveloperCertificates', [])
    require(isinstance(certs, list) and len(certs) == 1 and isinstance(certs[0], bytes) and certs[0],
            'Missing or ambiguous distribution certificate')
    fingerprint = hashlib.sha1(certs[0]).hexdigest()
    return f'anchor apple generic and certificate leaf = H"{fingerprint}"'


def verify_distribution(bundle, rights):
    path = bundle / 'embedded.mobileprovision'
    require(path.is_file() and not path.is_symlink(), 'Missing embedded profile in ' + bundle.name)
    profile = plistlib.loads(subprocess.check_output(['security', 'cms', '-D', '-i', str(path)]))
    requirement = profile_requirement(profile, rights, datetime.now(timezone.utc).replace(tzinfo=None))
    # --deep checks nested signatures for integrity, but -R only checks the item named on the command line.
    frameworks = bundle / 'Frameworks'
    require(not frameworks.is_symlink(), 'Unexpected link to Frameworks')
    for part in [bundle, *frameworks.rglob('*.framework'), *frameworks.rglob('*.dylib')]:
        require(not part.is_symlink(), 'Unexpected link in signed components')
        subprocess.run(['codesign', '--verify', '--strict', '-R=' + requirement, str(part)], check=True)


def verify_executable(bundle, manifest):
    name = manifest.get('CFBundleExecutable')
    require(isinstance(name, str) and name and Path(name).name == name, 'Invalid executable name')
    binary = bundle / name
    require(binary.is_file() and not binary.is_symlink(), 'Missing executable in ' + bundle.name)
    require(not re.search(rb'/Users/[^/\0\r\n]+/', binary.read_bytes()),
            'Local build path in ' + bundle.name)


def inspect(bundle):
    manifest = plistlib.loads((bundle / 'Info.plist').read_bytes())
    verify_executable(bundle, manifest)
    subprocess.run(['codesign', '--verify', '--strict', '--deep', str(bundle)], check=True)
    rights = subprocess.check_output(['codesign', '-d', '--entitlements', '-', '--xml', str(bundle)],
                                     stderr=subprocess.DEVNULL)
    return manifest, plistlib.loads(rights)


def notification_service(app):
    extensions = list(app.rglob('*.appex'))
    expected = app / 'PlugIns/FaroNoticesService.appex'
    require(extensions == [expected] and expected.is_dir() and not expected.is_symlink(),
            'Expected only the Faro notification extension')
    return expected


def verify_export(ipa, bundle_id, team, build):
    with tempfile.TemporaryDirectory(prefix='faro-export-') as folder:
        subprocess.run(['ditto', '-x', '-k', ipa, folder], check=True)
        app, = (Path(folder) / 'Payload').glob('*.app')
        notice = notification_service(app)
        targets = [inspect(app), inspect(notice)]
        verify_targets(targets, bundle_id, team, build)
        for bundle, (_, rights) in zip((app, notice), targets):
            verify_distribution(bundle, rights)
        verify_resources(app)


if __name__ == '__main__':
    try:
        if len(sys.argv) == 3 and sys.argv[1] == '--resources':
            verify_resources(Path(sys.argv[2]))
            print('Verified iOS app resources against the UI build, Capacitor and privacy manifests.')
            sys.exit(0)
        if len(sys.argv) != 5:
            sys.exit('Usage: verify-ios-export.py IPA BUNDLE_ID TEAM BUILD | --resources APP')
        verify_export(*sys.argv[1:])
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError, plistlib.InvalidFileException) as error:
        sys.exit(f'App Store export verification failed. {error}')
    print('Verified exported iPhone and iPad app, distribution profiles, signatures, notification extension and resources.')
