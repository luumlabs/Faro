# Faro's protected access on macOS

You turn it on in the signed desktop app, in **Settings › This Mac › Use the Mac with the screen locked**. Faro installs a service, an authorization plug-in and two protection processes. macOS asks for administrator approval. Accessibility and Screen Recording are granted to Faro. Accessibility and Input Monitoring are granted to Faro Guardian.

The first profile only allows the test from Settings. It checks a throwaway window with a real click, a ScreenCaptureKit capture and a temporary item in the login Keychain. After going back to the lock screen, you sign in as usual and confirm the coverage before the service is enabled. The native report ties the result to the exact macOS version and the fingerprints of the installed components. The service checks the signed fingerprints of Faro, its native client and Faro Guardian. An update that changes those fingerprints means setting up access again. The same panel turns the service off and removes it.

## Scope

- The service grants a single-use permission to one signed Faro run and conversation, in the graphical session of the authorized user. First it requires recent evidence from both protections and from the connected displays.
- During the run, the authenticated viewer can follow the task of its conversation. The viewer needs an active grant. Physical input, a lost protection or the end of the errand revokes access and asks for the lock.
- Protected actions use Accessibility, input and capture inside `macctl`. That process can stop sending and confirm that it has stopped. The usual mode can keep using the Cua Driver adapter. Faro's own browser keeps its own session.
- The installer keeps the earlier branches of the policy. If another app changes that policy, Faro suspends protected access and asks you to reconcile the installation. Sign-in before a graphical session and FileVault's boot login are out of scope.

## Removal and recovery

Before deleting Faro.app, remove access from the same Settings panel. Dragging Faro.app to the Trash does not remove the root service or the login plug-in. If the app is already gone, the installer stays in its folder:

```bash
sudo "/Library/Application Support/Faro/LockedUse/FaroLockInstaller" recover
```

Recovery turns the service off and waits for it when it is running; if it has already ended, it checks that no work is left unreleased. It restores the saved `system.login.screensaver` rule, removes the `com.faro.locked-use.remote` and `com.faro.locked-use.load-check` rights, unloads and deletes `/Library/LaunchDaemons/com.faro.locked-use.broker.plist`, removes `/Library/Security/SecurityAgentPlugins/FaroLockAuth.bundle` and deletes `/Library/Application Support/Faro/LockedUse` (service, installer, `Faro Guardian.app`, configuration and reports). FileVault's boot login is unchanged. macOS removes its own cached copy of the plug-in. The staging folder `/Library/Application Support/FaroLockedUseStaging` may keep the installation's lock file.

If recovery fails because of a changed policy or unreleased work, keep the files and reinstall the same signed Faro version to use its recovery panel. Do not delete the plug-in or reset the authorization database by hand.

After quitting Faro, turn off its item in *System Settings › General › Login Items & Extensions*. If you installed the supervisor, `bash scripts/uninstall-supervisor.sh` removes it. Without the repository, follow the [manual cleanup commands](../../SECURITY.md#uninstalling-faro). To discard your data, delete `~/Library/Application Support/Faro` in Finder: it holds conversations, encrypted secrets, models, logs and the private tunnel, and deleting it unpairs this Mac from your phone. The **Faro Safe Storage** item stays apart in the login Keychain. Delete it in Keychain Access only once you have discarded all the encrypted data you might want to restore. Time Machine and other external backups keep their own history.

## Building

`bash native/locked-use/build.sh` builds and signs the components. `bash native/macctl/build.sh --test` builds the client and runs its tests. `swift test --package-path native/locked-use` runs the tests of the service and the watchdog after generating the sources. The build scripts do not install system components. Desktop packaging uses the same Apple identity for the app and its plug-in.

`prepare.py` checks the contents of [upstream.json](upstream.json), generates the source code and applies [Faro's patches](patches/). The authorization, protection and recovery base comes from [open-computer-use](https://github.com/iFurySt/open-computer-use/tree/1263960a888e77297e551b560206bd44fd1b53e5) and keeps its [MIT license](vendor/ocu/LICENSE). Faro adds the signed channel, the runtime integration, the configuration and its own activation test. The lock request and part of the directed input depend on macOS interfaces whose availability is checked at run time.

The public reference design describes locked use in ChatGPT: [OpenAI Locked Use](https://learn.chatgpt.com/docs/computer-use#locked-use). The plug-in API belongs to macOS: [Apple Authorization Plug-ins](https://developer.apple.com/documentation/security/extending-authorization-services-with-plug-ins).
