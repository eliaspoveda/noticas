package com.grupico.noticas;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.IOException;

public class SecurityFixesTest {
    @Test
    public void readStreamBoundedAcceptsWithinLimitAndRejectsOversized() throws IOException {
        byte[] ok = new byte[1024];
        for (int i = 0; i < ok.length; i++) ok[i] = (byte) (i & 0xff);
        assertArrayEquals(ok, MainActivity.readStreamBounded(new ByteArrayInputStream(ok), 1024));
        assertNull(MainActivity.readStreamBounded(new ByteArrayInputStream(ok), 1023));
    }

    @Test
    public void isAllowedSharedUriRejectsNull() {
        assertFalse(MainActivity.isAllowedSharedUri(null, "com.grupico.noticas.photos"));
    }
}
