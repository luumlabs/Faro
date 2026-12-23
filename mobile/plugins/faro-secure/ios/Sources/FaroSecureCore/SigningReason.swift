// SigningReason.swift — the sentence Face ID shows is decided here, from the message itself.
//
// A page that has been tampered with could offer a harmless sentence over a message that does something else, so what
// is being signed is read from the message (its prefix and, for a request, its method and path) and said in words that
// live in this file. The page adds a detail, in quotes, only to a permission card: what is being approved. A message of
// a kind this app does not know is not signed.
//
// The formats are the server's: server/src/api/proof.ts (`faro:<METHOD> <path>:v1…`), server/src/gate/approvals.ts
// (`faro-approval:v2:`, `faro-autonomy:v1:`, `faro-rule-delete:v1:`) and server/src/gate/privacy.ts
// (`faro-erase:v1:`).
//
// SigningReason.java, in the Android app, holds the same two lists word for word: ui/test/prueba-firmada.test.ts
// compares them, and looks in them for everything the page signs.

import Foundation

public enum SigningReason {
    private typealias Words = (what: String, es: String, en: String)

    /// How the message begins of what is not a request.
    private static let acts: [Words] = [
        ("faro-erase:v1:", "Borrar todo lo que Faro guarda de ti", "Erase everything Faro keeps about you"),
        ("faro-autonomy:v1:", "Dejar que Faro haga las cosas solo y solo pregunte por dinero", "Let Faro do things on its own and ask only about money"),
        ("faro-rule-delete:v1:", "Quitar una regla: Faro podrá hacer más sin preguntarte", "Remove a rule: Faro will be able to do more without asking"),
    ]

    /// The requests, with `*` for a part of the path that changes.
    private static let requests: [Words] = [
        ("GET /api/export", "Exportar todo lo que Faro guarda de ti", "Export everything Faro keeps about you"),
        ("POST /api/vault/cards", "Guardar una tarjeta para que Faro pueda pagar con ella", "Save a card so Faro can pay with it"),
        ("POST /api/vault/logins", "Guardar una contraseña para que Faro pueda usarla", "Save a password so Faro can use it"),
        ("POST /api/vault/create-requests/*/save", "Guardar una contraseña para que Faro pueda usarla", "Save a password so Faro can use it"),
        ("POST /api/conversations/*/credentials", "Guardar una contraseña para que Faro pueda usarla", "Save a password so Faro can use it"),
        ("POST /api/conversations/*/messages", "Guardar una contraseña para que Faro pueda usarla", "Save a password so Faro can use it"),
        ("POST /api/connectors/proton/key-request/*/save", "Guardar una contraseña para que Faro pueda usarla", "Save a password so Faro can use it"),
        ("PATCH /api/vault/*", "Cambiar una cuenta guardada en tu Cofre", "Update a saved account in your Vault"),
        ("DELETE /api/vault/*", "Quitar algo de tu Cofre", "Remove something from your Vault"),
        ("POST /api/asks/*/answer", "Cambiar una cuenta del Cofre como propone Faro", "Change a saved account as Faro proposes"),
        ("PUT /api/budget", "Subir o quitar el tope de lo que Faro puede gastar", "Raise or remove what Faro may spend"),
        ("POST /api/providers/*/connect", "Poner una llave para que Faro piense con ella", "Add a key for Faro to think with"),
        ("POST /api/provider-key/*/save", "Poner una llave para que Faro piense con ella", "Add a key for Faro to think with"),
    ]

    /// The sentence for the Face ID sheet. Throws for a message Faro does not sign.
    public static func sentence(for message: String, said: String, spanish: Bool) throws -> String {
        func say(_ words: Words) -> String { spanish ? words.es : words.en }
        if let act = acts.first(where: { message.hasPrefix($0.what) }) { return say(act) }
        if let asked = request(in: message) {
            if let known = requests.first(where: { asked.range(of: "^\($0.what.replacingOccurrences(of: "*", with: "[^/]+"))$", options: .regularExpression) != nil }) { return say(known) }
            return spanish ? "Darle más mano a Faro" : "Give Faro more room"
        }
        guard let always = approval(in: message) else {
            throw FaroSecureError.invalidArgument("Esto no es algo que Faro firme.")
        }
        let lead = always ? (spanish ? "Permitir siempre" : "Always allow") : (spanish ? "Aprobar" : "Approve")
        let detail = clean(said)
        return detail.isEmpty ? lead : "\(lead): «\(detail)»"
    }

    /// The request a message signs, `<METHOD> <path>`: faro:<METHOD> <path>:v1\n<nonce>\n<sha256 hex>
    private static func request(in message: String) -> String? {
        guard message.hasPrefix("faro:") else { return nil }
        let lines = message.split(separator: "\n", omittingEmptySubsequences: false)
        guard lines.count == 3, lines[0].hasSuffix(":v1"), !lines[1].isEmpty, lines[2].count == 64 else { return nil }
        let asked = String(lines[0].dropFirst("faro:".count).dropLast(":v1".count))
        return asked.range(of: "^(GET|POST|PUT|PATCH|DELETE) /api/[^? ]+$", options: .regularExpression) == nil ? nil : asked
    }

    /// Whether a permission card is approved for always, or only once; nil when the message approves none:
    /// faro-approval:v2:<id>:<decision>:<hash>:<rule|->
    private static func approval(in message: String) -> Bool? {
        guard message.hasPrefix("faro-approval:v2:") else { return nil }
        let parts = message.dropFirst("faro-approval:v2:".count).split(separator: ":", maxSplits: 3, omittingEmptySubsequences: false)
        guard parts.count >= 3 else { return nil }
        switch parts[1] {
        case "approve": return false
        case "always": return true
        default: return nil
        }
    }

    /// The page's detail as one short line: no line breaks, no control characters, no guillemets of its own.
    private static func clean(_ said: String) -> String {
        let flat = said.unicodeScalars.map { CharacterSet.controlCharacters.contains($0) || CharacterSet.newlines.contains($0) ? " " : String($0) }.joined()
        let single = flat.replacingOccurrences(of: "«", with: "").replacingOccurrences(of: "»", with: "").split(separator: " ", omittingEmptySubsequences: true).joined(separator: " ")
        return single.count > 90 ? String(single.prefix(89)) + "…" : single
    }
}
