// The staging folder and output share a volume. An interrupted build leaves
// either the previous app or the complete replacement at the public path.
import Darwin
import Foundation

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

guard CommandLine.arguments.count == 4 else { fail("commit-mac-build.swift <app> <destino> <bundle-id>") }
let source = CommandLine.arguments[1]
let destination = CommandLine.arguments[2]
let bundleID = CommandLine.arguments[3]

func kind(_ path: String) -> FileAttributeType? {
    try? FileManager.default.attributesOfItem(atPath: path)[.type] as? FileAttributeType
}

func isBuild(_ path: String) -> Bool {
    let contents = path + "/Contents"
    guard kind(path) == .typeDirectory, kind(contents) == .typeDirectory,
          kind(contents + "/Info.plist") == .typeRegular,
          let data = try? Data(contentsOf: URL(fileURLWithPath: contents + "/Info.plist")),
          let info = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
          info["CFBundleIdentifier"] as? String == bundleID,
          info["CFBundleExecutable"] as? String == "Faro" else { return false }
    return kind(contents + "/MacOS/Faro") == .typeRegular
        && FileManager.default.isExecutableFile(atPath: contents + "/MacOS/Faro")
        && kind(contents + "/Resources/app.asar") == .typeRegular
}

guard isBuild(source) else { fail("Paquete de Faro incompleto en \(source)") }
if renamex_np(source, destination, UInt32(RENAME_EXCL)) == 0 { exit(0) }
guard errno == EEXIST else { fail("No se pudo instalar \(destination): \(String(cString: strerror(errno)))") }
guard isBuild(destination) else { fail("Se conserva \(destination). Elige otra carpeta con FARO_OUT_DIR.") }
// After a successful exchange the old bundle is inside the private staging folder.
if renamex_np(source, destination, UInt32(RENAME_SWAP)) != 0 {
    fail("No se pudo reemplazar \(destination): \(String(cString: strerror(errno)))")
}
