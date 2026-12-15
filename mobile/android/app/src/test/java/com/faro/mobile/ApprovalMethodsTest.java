package com.faro.mobile;

import org.junit.Test;
import static org.junit.Assert.*;

public class ApprovalMethodsTest {
    @Test public void upgradingAndroidDoesNotOfferAPinForAFingerprintOnlyKey() {
        int keyBiometric = 2, keyCredential = 1, promptStrong = 15, promptCredential = 32768;
        ApprovalMethods upgraded = ApprovalMethods.fromKey(keyBiometric, keyBiometric, keyCredential);
        assertFalse(upgraded.credential());
        assertEquals(promptStrong, upgraded.promptMask(promptStrong, promptCredential));
        assertEquals(promptCredential, ApprovalMethods.fromKey(keyCredential, keyBiometric, keyCredential).promptMask(promptStrong, promptCredential));
        assertEquals(promptStrong | promptCredential,
            ApprovalMethods.fromKey(keyBiometric | keyCredential, keyBiometric, keyCredential).promptMask(promptStrong, promptCredential));
        assertEquals(0, ApprovalMethods.fromKey(4, keyBiometric, keyCredential).promptMask(promptStrong, promptCredential));
    }
}
