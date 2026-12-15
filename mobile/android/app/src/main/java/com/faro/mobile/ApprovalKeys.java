package com.faro.mobile;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.hardware.fingerprint.FingerprintManager;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyInfo;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.biometric.BiometricManager;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.cert.Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.UUID;

/** Promote a pending key by changing the durable alias only after the base accepts its public key. */
final class ApprovalKeys {
    private static final String PREFIX = "faro.mobile.approval.";
    private final Context context;
    private final SharedPreferences slots;

    ApprovalKeys(Context context) {
        this.context = context;
        slots = context.getSharedPreferences("faro.approval.slots", Context.MODE_PRIVATE);
    }

    record Public(String value, boolean hardware) {}

    private static String publicValue(KeyStore ks, String alias) throws Exception {
        Certificate certificate = alias == null ? null : ks.getCertificate(alias);
        return certificate == null ? null : Base64.encodeToString(certificate.getPublicKey().getEncoded(), Base64.NO_WRAP);
    }

    private static KeyInfo info(PrivateKey key) throws Exception {
        return KeyFactory.getInstance("EC", "AndroidKeyStore").getKeySpec(key, KeyInfo.class);
    }

    private static Public inspect(KeyStore ks, String alias) throws Exception {
        String value = publicValue(ks, alias);
        if (value == null) return new Public(null, false);
        PrivateKey key = (PrivateKey) ks.getKey(alias, null);
        return new Public(value, info(key).isInsideSecureHardware());
    }

    synchronized Public current() throws Exception {
        return inspect(SecureItems.keyStore(), slots.getString("active", null));
    }

    synchronized Public create(boolean pending) throws Exception {
        KeyStore ks = SecureItems.keyStore();
        String slot = pending ? "pending" : "active";
        String previous = slots.getString(slot, null);
        String alias = PREFIX + UUID.randomUUID();
        Public key;
        try {
            try {
                generate(alias, false);
            } catch (GeneralSecurityException | RuntimeException e) {
                if (!canFallBackToScreenLock()) throw e;
                generate(alias, true);
            }
            key = inspect(ks, alias);
            SecureItems.commit(slots.edit().putString(slot, alias));
        } catch (Exception e) {
            ks.deleteEntry(alias);
            throw e;
        }
        if (previous != null) ks.deleteEntry(previous);
        return key;
    }

    private boolean canFallBackToScreenLock() {
        KeyguardManager lock = context.getSystemService(KeyguardManager.class);
        int status = BiometricManager.from(context).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        boolean absent = status == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE || status == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED;
        boolean unknownWithoutFingerprint = false;
        if (Build.VERSION.SDK_INT < 30 && status == BiometricManager.BIOMETRIC_STATUS_UNKNOWN) {
            // Android 9 can report UNKNOWN for an empty sensor. Keystore already refused the per-use key.
            FingerprintManager fingerprints = context.getSystemService(FingerprintManager.class);
            unknownWithoutFingerprint = fingerprints == null || !fingerprints.hasEnrolledFingerprints();
        }
        return ScreenLockApproval.mayFallBack(Build.VERSION.SDK_INT, lock != null && lock.isDeviceSecure(), absent, unknownWithoutFingerprint);
    }

    private static void generate(String alias, boolean screenLock) throws GeneralSecurityException {
        KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(true);
        if (Build.VERSION.SDK_INT >= 30) {
            spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG | KeyProperties.AUTH_DEVICE_CREDENTIAL);
        } else if (screenLock) {
            spec.setUserAuthenticationValidityDurationSeconds(ScreenLockApproval.WINDOW_SECONDS);
        } else {
            spec.setUserAuthenticationValidityDurationSeconds(-1);
            spec.setInvalidatedByBiometricEnrollment(true);
        }
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC", "AndroidKeyStore");
        generator.initialize(spec.build());
        generator.generateKeyPair();
    }

    synchronized boolean promote(String publicKey) throws Exception {
        KeyStore ks = SecureItems.keyStore();
        String current = slots.getString("active", null);
        if (publicKey.equals(publicValue(ks, current))) return true;
        String pending = slots.getString("pending", null);
        if (!publicKey.equals(publicValue(ks, pending))) return false;
        SecureItems.commit(slots.edit().putString("active", pending).remove("pending"));
        if (current != null) ks.deleteEntry(current);
        return true;
    }

    synchronized void discard() throws Exception {
        String pending = slots.getString("pending", null);
        if (pending == null) return;
        SecureItems.commit(slots.edit().remove("pending"));
        SecureItems.keyStore().deleteEntry(pending);
    }

    record Active(String alias, PrivateKey key, boolean screenLock, ApprovalMethods methods) {
        Signature signer() throws Exception {
            Signature sig = Signature.getInstance("SHA256withECDSA");
            sig.initSign(key);
            return sig;
        }
    }

    synchronized Active active() throws Exception {
        String alias = slots.getString("active", null);
        if (alias == null) return null;
        PrivateKey key = (PrivateKey) SecureItems.keyStore().getKey(alias, null);
        if (key == null) return null;
        // Follow the paired key's binding even if the person has since enrolled a fingerprint or updated Android.
        KeyInfo binding = info(key);
        boolean screenLock = binding.getUserAuthenticationValidityDurationSeconds() > 0;
        int types = KeyProperties.AUTH_BIOMETRIC_STRONG;
        if (!screenLock && Build.VERSION.SDK_INT >= 30) types = binding.getUserAuthenticationType();
        return new Active(alias, key, screenLock,
            ApprovalMethods.fromKey(types, KeyProperties.AUTH_BIOMETRIC_STRONG, KeyProperties.AUTH_DEVICE_CREDENTIAL));
    }

    synchronized byte[] signAfterScreenLock(ScreenLockApproval.Request<?> shown) throws Exception {
        Active active = active();
        if (active == null || !shown.matchesKey(active.alias(), active.screenLock())) throw new IllegalStateException();
        Signature sig = active.signer();
        sig.update(shown.message().getBytes(StandardCharsets.UTF_8));
        return sig.sign();
    }
}
