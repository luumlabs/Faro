package com.faro.mobile;

/** Keystore and BiometricPrompt use different bit masks for the same authenticators. */
record ApprovalMethods(boolean biometric, boolean credential) {
    static ApprovalMethods fromKey(int types, int strongBiometric, int deviceCredential) {
        return new ApprovalMethods((types & strongBiometric) != 0, (types & deviceCredential) != 0);
    }

    int promptMask(int strongBiometric, int deviceCredential) {
        return (biometric ? strongBiometric : 0) | (credential ? deviceCredential : 0);
    }
}
