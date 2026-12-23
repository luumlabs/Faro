package com.faro.mobile;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Intent;
import android.os.Build;
import android.security.keystore.UserNotAuthenticatedException;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.Signature;
import java.util.Locale;
import org.json.JSONObject;

@CapacitorPlugin(name = "FaroSecure")
public final class FaroSecurePlugin extends Plugin {
    private SecureItems items;
    private ApprovalKeys keys;
    private BiometricPrompt prompt;
    private final ScreenLockApproval<PluginCall> screenLock = new ScreenLockApproval<>();

    @Override public void load() {
        items = new SecureItems(getContext());
        keys = new ApprovalKeys(getContext());
    }

    private static JSObject response(String key, Object value) {
        JSObject obj = new JSObject();
        obj.put(key, value == null ? JSONObject.NULL : value);
        return obj;
    }

    private static JSObject publicResult(ApprovalKeys.Public key) {
        JSObject result = response("publicKey", key.value());
        result.put("secureEnclave", key.hardware());
        return result;
    }

    @PluginMethod public void createKey(PluginCall call) {
        try { call.resolve(publicResult(keys.create(call.getBoolean("pending", false)))); }
        catch (Exception e) { call.reject("A device lock or enrolled biometric is required.", "BIOMETRY_UNAVAILABLE"); }
    }

    @PluginMethod public void publicKey(PluginCall call) {
        try { call.resolve(publicResult(keys.current())); }
        catch (Exception e) { call.reject("Cannot read the approval key.", "KEYCHAIN_ERROR"); }
    }

    @PluginMethod public void commitKey(PluginCall call) {
        String value = call.getString("publicKey");
        if (value == null || value.isEmpty()) { call.reject("Missing public key.", "INVALID_ARGUMENT"); return; }
        try { call.resolve(response("committed", keys.promote(value))); }
        catch (Exception e) { call.reject("Could not commit the approval key.", "KEYCHAIN_ERROR"); }
    }

    @PluginMethod public void discardKey(PluginCall call) {
        try { keys.discard(); call.resolve(); }
        catch (Exception e) { call.reject("Could not discard the pending key.", "KEYCHAIN_ERROR"); }
    }

    @PluginMethod public void deviceName(PluginCall call) {
        boolean emulator = Build.FINGERPRINT.startsWith("generic") || Build.HARDWARE.equals("goldfish") || Build.HARDWARE.equals("ranchu");
        JSObject device = response("name", Build.MODEL);
        device.put("simulator", emulator);
        call.resolve(device);
    }

    private static String item(PluginCall call) {
        String name = call.getString("key");
        if (name == null || !name.matches("[a-zA-Z0-9._-]{1,128}")) { call.reject("Invalid item name.", "INVALID_ARGUMENT"); return null; }
        return name;
    }

    @PluginMethod public void getItem(PluginCall call) {
        String name = item(call);
        if (name == null) return;
        try { call.resolve(response("value", items.read(name))); }
        catch (Exception e) { call.reject("Could not read device storage.", "KEYCHAIN_ERROR"); }
    }

    @PluginMethod public void setItem(PluginCall call) {
        String name = item(call);
        if (name == null) return;
        String value = call.getString("value");
        if (value == null || value.length() > 65536) { call.reject("Invalid item value.", "INVALID_ARGUMENT"); return; }
        try { items.write(name, value); call.resolve(); }
        catch (Exception e) { call.reject("Could not write device storage.", "KEYCHAIN_ERROR"); }
    }

    @PluginMethod public void removeItem(PluginCall call) {
        String name = item(call);
        if (name == null) return;
        try { items.remove(name); call.resolve(); }
        catch (Exception e) { call.reject("Could not remove the device item.", "KEYCHAIN_ERROR"); }
    }

    @PluginMethod public void sign(PluginCall call) {
        String message = call.getString("message");
        boolean es = "es".equals(call.getString("lang", Locale.getDefault().getLanguage()));
        String title = message == null || message.length() > 16384 ? null : SigningReason.sentence(message, call.getString("reason"), es);
        if (title == null) { call.reject("Unrecognized signing request.", "INVALID_ARGUMENT"); return; }
        try {
            ApprovalKeys.Active active = keys.active();
            if (active == null) { call.reject("No approval key.", "NO_KEY"); return; }
            if (active.screenLock()) {
                getActivity().runOnUiThread(() -> confirmScreenLock(call, title, active.alias(), message));
            } else {
                confirm(call, title, active.signer(), message, active.methods());
            }
        } catch (Exception e) { call.reject("The approval key is unavailable.", "SIGN_FAILED"); }
    }

    private boolean confirmationOpen(PluginCall call) {
        if (prompt == null && !screenLock.busy()) return false;
        call.reject("Another confirmation is open.", "AUTH_FAILED");
        return true;
    }

    private void confirmScreenLock(PluginCall call, String title, String alias, String message) {
        if (confirmationOpen(call)) return;
        try {
            KeyguardManager lock = getContext().getSystemService(KeyguardManager.class);
            Intent intent = lock == null || !lock.isDeviceSecure() ? null :
                lock.createConfirmDeviceCredentialIntent(title, getContext().getString(R.string.app_name));
            if (intent == null) { call.reject("The approval key is unavailable.", "SIGN_FAILED"); return; }
            screenLock.begin(call, alias, message);
            startActivityForResult(call, intent, "screenLockConfirmed");
        } catch (RuntimeException e) {
            screenLock.finish(call, false);
            getBridge().releaseCall(call);
            call.reject("Device authentication unavailable.", "BIOMETRY_UNAVAILABLE");
        }
    }

    @ActivityCallback private void screenLockConfirmed(PluginCall call, ActivityResult result) {
        // A page reload or process recreation loses the original call. Its result cannot authorize a new one.
        boolean live = call != null && getBridge().getSavedCall(call.getCallbackId()) == call;
        ScreenLockApproval.Request<PluginCall> shown = screenLock.finish(call, live && result.getResultCode() == Activity.RESULT_OK);
        if (!live) return;
        if (shown == null) { call.reject("Confirmation did not finish.", "USER_CANCEL"); return; }
        try {
            byte[] signature = keys.signAfterScreenLock(shown);
            call.resolve(response("signature", Base64.encodeToString(signature, Base64.NO_WRAP)));
        } catch (UserNotAuthenticatedException e) {
            call.reject("Confirmation expired.", "AUTH_FAILED");
        } catch (Exception e) { call.reject("Signature could not be completed.", "SIGN_FAILED"); }
    }

    @PluginMethod public void authenticate(PluginCall call) {
        confirm(call, getContext().getString(R.string.faro_authenticate), null, null, new ApprovalMethods(true, Build.VERSION.SDK_INT >= 30));
    }

    private void confirm(PluginCall call, String title, Signature signing, String message, ApprovalMethods methods) {
        getActivity().runOnUiThread(() -> {
            if (confirmationOpen(call)) return;
            int authenticators = methods.promptMask(BiometricManager.Authenticators.BIOMETRIC_STRONG, BiometricManager.Authenticators.DEVICE_CREDENTIAL);
            if (authenticators == 0 || BiometricManager.from(getContext()).canAuthenticate(authenticators) != BiometricManager.BIOMETRIC_SUCCESS) {
                call.reject("Set up device authentication to continue.", "BIOMETRY_UNAVAILABLE"); return;
            }
            // The description and not the subtitle: that one is a single line, and what is signed has to be read whole.
            BiometricPrompt.PromptInfo.Builder builder = new BiometricPrompt.PromptInfo.Builder()
                .setTitle(getContext().getString(R.string.app_name)).setDescription(title).setAllowedAuthenticators(authenticators);
            if (!methods.credential()) builder.setNegativeButtonText(getContext().getString(android.R.string.cancel));
            try {
                prompt = new BiometricPrompt(getActivity(), ContextCompat.getMainExecutor(getContext()), new BiometricPrompt.AuthenticationCallback() {
                    @Override public void onAuthenticationError(int code, CharSequence detail) {
                        prompt = null;
                        if (signing == null) { call.resolve(response("ok", false)); return; }
                        boolean cancelled = code == BiometricPrompt.ERROR_USER_CANCELED || code == BiometricPrompt.ERROR_NEGATIVE_BUTTON || code == BiometricPrompt.ERROR_CANCELED;
                        call.reject("Confirmation did not finish.", cancelled ? "USER_CANCEL" : "AUTH_FAILED");
                    }
                    @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult auth) {
                        prompt = null;
                        if (signing == null) { call.resolve(response("ok", true)); return; }
                        try {
                            Signature confirmed = auth.getCryptoObject() == null ? null : auth.getCryptoObject().getSignature();
                            if (confirmed == null || confirmed != signing) throw new IllegalStateException();
                            confirmed.update(message.getBytes(StandardCharsets.UTF_8));
                            call.resolve(response("signature", Base64.encodeToString(confirmed.sign(), Base64.NO_WRAP)));
                        } catch (Exception e) { call.reject("Signature could not be completed.", "SIGN_FAILED"); }
                    }
                });
                if (signing == null) prompt.authenticate(builder.build());
                else prompt.authenticate(builder.build(), new BiometricPrompt.CryptoObject(signing));
            } catch (RuntimeException e) { prompt = null; call.reject("Device authentication unavailable.", "BIOMETRY_UNAVAILABLE"); }
        });
    }

    @Override protected void handleOnDestroy() {
        screenLock.finish(null, false);
        if (prompt != null) prompt.cancelAuthentication();
    }
}
