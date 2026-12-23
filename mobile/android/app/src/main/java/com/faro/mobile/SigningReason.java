package com.faro.mobile;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The trusted OS prompt derives the operation from the bytes to be signed. The two lists are those of
 * SigningReason.swift (mobile/plugins/faro-secure), word for word: it says how they are read.
 */
final class SigningReason {
    private static final String[][] ACTS = {
        {"faro-erase:v1:", "Borrar todo lo que Faro guarda de ti", "Erase everything Faro keeps about you"},
        {"faro-autonomy:v1:", "Dejar que Faro haga las cosas solo y solo pregunte por dinero", "Let Faro do things on its own and ask only about money"},
        {"faro-rule-delete:v1:", "Quitar una regla: Faro podrá hacer más sin preguntarte", "Remove a rule: Faro will be able to do more without asking"},
    };
    private static final String[][] REQUESTS = {
        {"GET /api/export", "Exportar todo lo que Faro guarda de ti", "Export everything Faro keeps about you"},
        {"POST /api/vault/cards", "Guardar una tarjeta para que Faro pueda pagar con ella", "Save a card so Faro can pay with it"},
        {"POST /api/vault/logins", "Guardar una contraseña para que Faro pueda usarla", "Save a password so Faro can use it"},
        {"POST /api/vault/create-requests/*/save", "Guardar una contraseña para que Faro pueda usarla", "Save a password so Faro can use it"},
        {"POST /api/conversations/*/credentials", "Guardar una contraseña para que Faro pueda usarla", "Save a password so Faro can use it"},
        {"POST /api/conversations/*/messages", "Guardar una contraseña para que Faro pueda usarla", "Save a password so Faro can use it"},
        {"POST /api/connectors/proton/key-request/*/save", "Guardar una contraseña para que Faro pueda usarla", "Save a password so Faro can use it"},
        {"PATCH /api/vault/*", "Cambiar una cuenta guardada en tu Cofre", "Update a saved account in your Vault"},
        {"DELETE /api/vault/*", "Quitar algo de tu Cofre", "Remove something from your Vault"},
        {"POST /api/asks/*/answer", "Cambiar una cuenta del Cofre como propone Faro", "Change a saved account as Faro proposes"},
        {"PUT /api/budget", "Subir o quitar el tope de lo que Faro puede gastar", "Raise or remove what Faro may spend"},
        {"POST /api/providers/*/connect", "Poner una llave para que Faro piense con ella", "Add a key for Faro to think with"},
        {"POST /api/provider-key/*/save", "Poner una llave para que Faro piense con ella", "Add a key for Faro to think with"},
    };
    private static final Pattern REQUEST = Pattern.compile("faro:((?:GET|POST|PUT|PATCH|DELETE) /api/[^?\\s]+):v1\\n[^\\n]+\\n[0-9a-fA-F]{64}");
    private static final Pattern APPROVAL = Pattern.compile("faro-approval:v2:[^:]+:(approve|always):[^:]+:.+");

    static String sentence(String message, String detail, boolean es) {
        int words = es ? 1 : 2;
        for (String[] act : ACTS) if (message.startsWith(act[0])) return act[words];
        Matcher request = REQUEST.matcher(message);
        if (request.matches()) {
            for (String[] known : REQUESTS) if (request.group(1).matches(known[0].replace("*", "[^/]+"))) return known[words];
            return es ? "Darle más mano a Faro" : "Give Faro more room";
        }
        Matcher approval = APPROVAL.matcher(message);
        if (!approval.matches()) return null;
        String lead = approval.group(1).equals("always") ? (es ? "Permitir siempre" : "Always allow") : (es ? "Aprobar" : "Approve");
        String clean = detail == null ? "" : detail.replaceAll("[\\p{C}«»\\s]+", " ").trim();
        return clean.isEmpty() ? lead : lead + " · " + clean.substring(0, Math.min(90, clean.length()));
    }
}
