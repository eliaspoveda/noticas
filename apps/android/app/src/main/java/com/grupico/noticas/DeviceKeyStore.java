package com.grupico.noticas;

import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Log;

import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Wraps and unwraps the 32-byte workspace key with a hardware-backed AES-256-GCM key in Android Keystore.
 * Called from Rust (`libnoticas_core.so`) via JNI so `account.json` and per-account trusted device keys
 * never store a plaintext workspace key on disk.
 */
public final class DeviceKeyStore {
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "noticas.workspace_key.v1";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;

    // Host JVM unit tests run with Build.VERSION.SDK_INT == 0 (no AndroidKeyStore provider).
    private static SecretKey hostTestKey;
    private static SecretKey cachedAndroidKey;

    private DeviceKeyStore() {}

    private static synchronized SecretKey getOrCreateKey(boolean create) throws Exception {
        if (Build.VERSION.SDK_INT == 0) {
            if (hostTestKey == null && create) {
                KeyGenerator kg = KeyGenerator.getInstance("AES");
                kg.init(256);
                hostTestKey = kg.generateKey();
            }
            return hostTestKey;
        }
        if (cachedAndroidKey != null) return cachedAndroidKey;
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                cachedAndroidKey = ((KeyStore.SecretKeyEntry) entry).getSecretKey();
                return cachedAndroidKey;
            }
            // Never overwrite an existing alias: regenerating would orphan all wrapped keys.
            Log.w("DeviceKeyStore", "Existing Keystore alias is not a SecretKeyEntry");
            return null;
        }
        if (!create) return null;
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        kg.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build());
        cachedAndroidKey = kg.generateKey();
        return cachedAndroidKey;
    }

    private static synchronized void clearCachedKey() {
        cachedAndroidKey = null;
    }

    /** Wraps `plaintext` under the device Keystore key, returning `iv (12B) || ciphertext || tag (16B)`, or null. */
    public static byte[] wrapKey(byte[] plaintext, byte[] aad) {
        if (plaintext == null || plaintext.length == 0) return null;
        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                SecretKey key = getOrCreateKey(true);
                if (key == null) return null;
                Cipher cipher = Cipher.getInstance(TRANSFORMATION);
                cipher.init(Cipher.ENCRYPT_MODE, key);
                if (aad != null && aad.length > 0) cipher.updateAAD(aad);
                byte[] iv = cipher.getIV();
                if (iv == null || iv.length != IV_BYTES) return null;
                byte[] ct = cipher.doFinal(plaintext);
                byte[] out = new byte[IV_BYTES + ct.length];
                System.arraycopy(iv, 0, out, 0, IV_BYTES);
                System.arraycopy(ct, 0, out, IV_BYTES, ct.length);
                return out;
            } catch (Throwable error) {
                clearCachedKey();
                if (attempt == 1) {
                    Log.w("DeviceKeyStore", "wrapKey failed", error);
                }
            }
        }
        return null;
    }

    /** Unwraps `iv (12B) || ciphertext || tag (16B)` produced by {@link #wrapKey}, or null on failure. */
    public static byte[] unwrapKey(byte[] wrapped, byte[] aad) {
        if (wrapped == null || wrapped.length <= IV_BYTES + (TAG_BITS / 8)) return null;
        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                SecretKey key = getOrCreateKey(false);
                if (key == null) return null;
                Cipher cipher = Cipher.getInstance(TRANSFORMATION);
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, wrapped, 0, IV_BYTES));
                if (aad != null && aad.length > 0) cipher.updateAAD(aad);
                return cipher.doFinal(wrapped, IV_BYTES, wrapped.length - IV_BYTES);
            } catch (Throwable error) {
                clearCachedKey();
                if (attempt == 1) {
                    Log.w("DeviceKeyStore", "unwrapKey failed", error);
                }
            }
        }
        return null;
    }
}
