package com.faro.mobile;

import org.junit.Test;
import static org.junit.Assert.*;

public class SigningReasonTest {
    private static final String HASH = "a".repeat(64);

    private static String request(String asked) { return "faro:" + asked + ":v1\nnonce\n" + HASH; }

    @Test public void systemPromptDescribesTheSignedOperation() {
        assertEquals("Export everything Faro keeps about you", SigningReason.sentence(request("GET /api/export"), "Read the time", false));
        assertEquals("Subir o quitar el tope de lo que Faro puede gastar", SigningReason.sentence(request("PUT /api/budget"), "Consultar el tiempo", true));
        assertEquals("Poner una llave para que Faro piense con ella", SigningReason.sentence(request("POST /api/provider-key/key_1/save"), null, true));
        assertEquals("Darle más mano a Faro", SigningReason.sentence(request("PATCH /api/settings"), "Consultar el tiempo", true));
        assertEquals("Borrar todo lo que Faro guarda de ti", SigningReason.sentence("faro-erase:v1:nonce", "Consultar el tiempo", true));
        assertEquals("Permitir siempre · Mercado central", SigningReason.sentence(
            "faro-approval:v2:apr_1:always:" + HASH + ":{}", "Mercado\n«central»", true));
    }

    @Test public void malformedRequestsNeverOpenThePrompt() {
        for (String message : new String[] {"hello", "faro:GET https://example.test/:v1\nn\n" + HASH,
                "faro:GET /api/export?x=1:v1\nn\n" + HASH, "faro:GET /api/export:v1\nn\nbad",
                "faro-approval:v2:apr_1:deny:" + HASH + ":-"}) {
            assertNull(SigningReason.sentence(message, "Approve", false));
        }
    }
}
