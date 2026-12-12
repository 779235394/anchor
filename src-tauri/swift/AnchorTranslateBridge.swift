import AppKit
import Foundation
import SwiftUI

#if canImport(Translation)
import Translation
#endif

private func allocCString(_ str: String) -> UnsafeMutablePointer<CChar> {
    return strdup(str)!
}

@_cdecl("anchor_mac_translate_free_string")
public func anchor_mac_translate_free_string(_ ptr: UnsafeMutablePointer<CChar>?) {
    if let ptr = ptr {
        free(ptr)
    }
}

@_cdecl("anchor_mac_translate_is_available")
public func anchor_mac_translate_is_available() -> Bool {
    #if canImport(Translation)
    if #available(macOS 15.0, *) {
        return true
    }
    #endif
    return false
}

#if canImport(Translation)
@available(macOS 15.0, *)
private func toLocaleLanguage(_ code: String) -> Locale.Language {
    switch code {
    case "zh-Hans":
        return Locale.Language(identifier: "zh-Hans")
    case "zh-Hant":
        return Locale.Language(identifier: "zh-Hant")
    default:
        return Locale.Language(identifier: code)
    }
}

@available(macOS 15.0, *)
private struct NativeStatusResponse: Encodable {
    let installedLangs: [String]
    let supportedLangs: [String]
}

@available(macOS 15.0, *)
private struct NativeBatchResponse: Encodable {
    let ok: Bool
    let translations: [String]
    let missingLangs: [String]
    let error: String?
}

@available(macOS 15.0, *)
private struct NativeDownloadResponse: Encodable {
    let ok: Bool
    let cancelled: Bool
    let error: String?
}

/// 并发探测所有受支持语种对的离线翻译包安装状态，缩短多语种组合初始化耗时
@available(macOS 15.0, *)
private func probeInstalledLanguages(_ langs: [String]) async -> (Set<String>, Set<String>) {
    var pairs: [(String, String)] = []
    for i in 0..<langs.count {
        for j in (i + 1)..<langs.count {
            pairs.append((langs[i], langs[j]))
        }
    }

    var installed = Set<String>()
    var supported = Set<String>()

    await withTaskGroup(of: (String, String, LanguageAvailability.Status).self) { group in
        for (a, b) in pairs {
            group.addTask {
                let availability = LanguageAvailability()
                let status = await availability.status(
                    from: toLocaleLanguage(a),
                    to: toLocaleLanguage(b)
                )
                return (a, b, status)
            }
        }
        for await (a, b, status) in group {
            switch status {
            case .installed:
                installed.insert(a)
                installed.insert(b)
                supported.insert(a)
                supported.insert(b)
            case .supported:
                supported.insert(a)
                supported.insert(b)
            case .unsupported:
                break
            @unknown default:
                break
            }
        }
    }
    return (installed, supported)
}

@available(macOS 15.0, *)
private struct SilentTranslateHostView: View {
    let sourceCode: String
    let targetCode: String
    let texts: [String]
    let onFinish: @Sendable ([String]?, String?) -> Void

    @State private var config: TranslationSession.Configuration?
    @State private var done = false

    var body: some View {
        Color.clear
            .frame(width: 1, height: 1)
            .onAppear {
                config = TranslationSession.Configuration(
                    source: toLocaleLanguage(sourceCode),
                    target: toLocaleLanguage(targetCode)
                )
            }
            .translationTask(config) { session in
                do {
                    let reqs = texts.enumerated().map { idx, t in
                        TranslationSession.Request(sourceText: t, clientIdentifier: String(idx))
                    }
                    let responses = try await session.translations(from: reqs)
                    var ordered = Array(repeating: "", count: texts.count)
                    for r in responses {
                        if let cid = r.clientIdentifier, let idx = Int(cid), idx >= 0, idx < ordered.count {
                            ordered[idx] = r.targetText
                        }
                    }
                    finish(ordered, nil)
                } catch {
                    finish(nil, "macOS 本地翻译失败：\(error.localizedDescription)")
                }
            }
    }

    private func finish(_ results: [String]?, _ error: String?) {
        guard !done else { return }
        done = true
        onFinish(results, error)
    }
}

/// 封装隐藏 SwiftUI 翻译宿主窗口的关闭句柄，确保正常完成、超时退出以及超时后迟到注册均可安全关闭窗口防泄漏
private final class WindowCleanupBox: @unchecked Sendable {
    private let lock = NSLock()
    private var cleanup: (() -> Void)?
    private var cancelled = false

    var isCancelled: Bool {
        lock.lock()
        let v = cancelled
        lock.unlock()
        return v
    }

    func register(_ handler: @escaping () -> Void) {
        lock.lock()
        let alreadyCancelled = cancelled
        if !alreadyCancelled {
            cleanup = handler
        }
        lock.unlock()
        if alreadyCancelled {
            DispatchQueue.main.async {
                handler()
            }
        }
    }

    func runAndClear() {
        lock.lock()
        cancelled = true
        let handler = cleanup
        cleanup = nil
        lock.unlock()
        if let handler = handler {
            DispatchQueue.main.async {
                handler()
            }
        }
    }
}

@available(macOS 15.0, *)
private func runBatchViaHiddenHostingWindow(
    srcCode: String,
    tgtCode: String,
    texts: [String],
    cleanupBox: WindowCleanupBox? = nil
) async -> ([String]?, String?) {
    await withCheckedContinuation { continuation in
        DispatchQueue.main.async {
            if cleanupBox?.isCancelled == true {
                continuation.resume(returning: (nil, "系统翻译执行超时"))
                return
            }
            var helperWindow: NSWindow?
            var resumed = false
            let closeWindow: () -> Void = {
                helperWindow?.orderOut(nil)
                helperWindow?.close()
                helperWindow = nil
            }
            let finish: @Sendable ([String]?, String?) -> Void = { results, err in
                DispatchQueue.main.async {
                    closeWindow()
                    guard !resumed else { return }
                    resumed = true
                    continuation.resume(returning: (results, err))
                }
            }
            cleanupBox?.register {
                closeWindow()
                if !resumed {
                    resumed = true
                    continuation.resume(returning: (nil, "系统翻译执行超时"))
                }
            }

            let hosting = NSHostingController(
                rootView: SilentTranslateHostView(
                    sourceCode: srcCode,
                    targetCode: tgtCode,
                    texts: texts,
                    onFinish: finish
                )
            )
            let win = NSWindow(
                contentRect: NSRect(x: -10000, y: -10000, width: 1, height: 1),
                styleMask: [.borderless],
                backing: .buffered,
                defer: false
            )
            win.isReleasedWhenClosed = false
            win.alphaValue = 0.0
            win.ignoresMouseEvents = true
            win.contentViewController = hosting
            helperWindow = win
            win.orderBack(nil)
        }
    }
}

@available(macOS 15.0, *)
private struct DownloadSheetHostView: View {
    let sourceCode: String
    let targetCode: String
    let onFinish: @Sendable (Int32, String?) -> Void

    @State private var config: TranslationSession.Configuration?
    @State private var statusText: String = "正在准备系统翻译语言包…"
    @State private var finished = false

    var body: some View {
        VStack(spacing: 14) {
            ProgressView()
                .controlSize(.regular)
            Text(statusText)
                .font(.system(size: 13, weight: .medium))
                .multilineTextAlignment(.center)
                .foregroundStyle(.primary)
            Text("系统将仅下载缺失的本地离线语言包，完成后自动关闭此窗口。")
                .font(.system(size: 11.5))
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
            Button("取消") {
                finish(code: 2, error: "已取消下载")
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
        .padding(20)
        .frame(width: 340, height: 156)
        .onAppear {
            config = TranslationSession.Configuration(
                source: toLocaleLanguage(sourceCode),
                target: toLocaleLanguage(targetCode)
            )
        }
        .translationTask(config) { session in
            do {
                await MainActor.run {
                    statusText = "请在系统弹窗中确认下载语言包…"
                }
                try await session.prepareTranslation()
                finish(code: 0, error: nil)
            } catch {
                finish(code: 1, error: error.localizedDescription)
            }
        }
    }

    private func finish(code: Int32, error: String?) {
        guard !finished else { return }
        finished = true
        onFinish(code, error)
    }
}
#endif

private func waitWithRunLoopSafety(timeoutSeconds: Double, run: (@escaping @Sendable () -> Void) -> Void) -> Bool {
    if Thread.isMainThread {
        var finished = false
        run {
            DispatchQueue.main.async {
                finished = true
            }
        }
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        while !finished && Date() < deadline {
            RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }
        return finished
    } else {
        let sem = DispatchSemaphore(value: 0)
        run {
            sem.signal()
        }
        return sem.wait(timeout: .now() + timeoutSeconds) == .success
    }
}

@_cdecl("anchor_mac_translate_statuses_json")
public func anchor_mac_translate_statuses_json(
    _ langsJsonPtr: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar> {
    guard let langsJsonPtr = langsJsonPtr else {
        return allocCString("{\"installedLangs\":[],\"supportedLangs\":[]}")
    }
    let langsJson = String(cString: langsJsonPtr)
    guard let data = langsJson.data(using: .utf8),
          let langs = try? JSONDecoder().decode([String].self, from: data)
    else {
        return allocCString("{\"installedLangs\":[],\"supportedLangs\":[]}")
    }

    #if canImport(Translation)
    if #available(macOS 15.0, *) {
        let lock = NSLock()
        var resultJson = "{\"installedLangs\":[],\"supportedLangs\":[]}"
        _ = waitWithRunLoopSafety(timeoutSeconds: 8.0) { done in
            Task.detached(priority: .userInitiated) {
                let (installed, supported) = await probeInstalledLanguages(langs)
                let payload = NativeStatusResponse(
                    installedLangs: Array(installed).sorted(),
                    supportedLangs: Array(supported).sorted()
                )
                if let encoded = try? JSONEncoder().encode(payload),
                   let s = String(data: encoded, encoding: .utf8)
                {
                    lock.lock()
                    resultJson = s
                    lock.unlock()
                }
                done()
            }
        }
        lock.lock()
        let snapshot = resultJson
        lock.unlock()
        return allocCString(snapshot)
    }
    #endif

    return allocCString("{\"installedLangs\":[],\"supportedLangs\":[]}")
}

@_cdecl("anchor_mac_translate_batch_json")
public func anchor_mac_translate_batch_json(
    _ srcPtr: UnsafePointer<CChar>?,
    _ tgtPtr: UnsafePointer<CChar>?,
    _ textsJsonPtr: UnsafePointer<CChar>?,
    _ allLangsJsonPtr: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar> {
    guard let srcPtr = srcPtr,
          let tgtPtr = tgtPtr,
          let textsJsonPtr = textsJsonPtr
    else {
        return allocCString("{\"ok\":false,\"translations\":[],\"missingLangs\":[],\"error\":\"无效的翻译参数\"}")
    }
    let srcCode = String(cString: srcPtr)
    let tgtCode = String(cString: tgtPtr)
    let textsJson = String(cString: textsJsonPtr)
    let allLangs: [String] = {
        if let ptr = allLangsJsonPtr,
           let d = String(cString: ptr).data(using: .utf8),
           let arr = try? JSONDecoder().decode([String].self, from: d)
        {
            return arr
        }
        return ["en", "zh-Hans", "zh-Hant", "ja", "ko", "de", "fr", "es", "ru"]
    }()

    guard let data = textsJson.data(using: .utf8),
          let texts = try? JSONDecoder().decode([String].self, from: data)
    else {
        return allocCString("{\"ok\":false,\"translations\":[],\"missingLangs\":[],\"error\":\"待翻译文本解析失败\"}")
    }

    if texts.isEmpty {
        return allocCString("{\"ok\":true,\"translations\":[],\"missingLangs\":[],\"error\":null}")
    }

    #if canImport(Translation)
    if #available(macOS 15.0, *) {
        let lock = NSLock()
        let cleanupBox = WindowCleanupBox()
        var outJson = "{\"ok\":false,\"translations\":[],\"missingLangs\":[],\"error\":\"系统翻译执行超时\"}"

        let completed = waitWithRunLoopSafety(timeoutSeconds: 25.0) { done in
            Task.detached(priority: .userInitiated) {
                let availability = LanguageAvailability()
                let srcLang = toLocaleLanguage(srcCode)
                let tgtLang = toLocaleLanguage(tgtCode)
                let status = await availability.status(from: srcLang, to: tgtLang)

                let encodeResp: (NativeBatchResponse) -> String = { resp in
                    if let d = try? JSONEncoder().encode(resp), let s = String(data: d, encoding: .utf8) {
                        return s
                    }
                    return "{\"ok\":false,\"translations\":[],\"missingLangs\":[],\"error\":\"编码结果失败\"}"
                }

                let produced: String
                switch status {
                case .installed:
                    #if compiler(>=6.2)
                    if #available(macOS 26.0, *) {
                        do {
                            let session = TranslationSession(installedSource: srcLang, target: tgtLang)
                            let reqs = texts.enumerated().map { idx, t in
                                TranslationSession.Request(sourceText: t, clientIdentifier: String(idx))
                            }
                            let responses = try await session.translations(from: reqs)
                            var ordered = Array(repeating: "", count: texts.count)
                            for r in responses {
                                if let cid = r.clientIdentifier, let idx = Int(cid), idx >= 0, idx < ordered.count {
                                    ordered[idx] = r.targetText
                                }
                            }
                            produced = encodeResp(
                                NativeBatchResponse(ok: true, translations: ordered, missingLangs: [], error: nil)
                            )
                        } catch {
                            produced = encodeResp(
                                NativeBatchResponse(
                                    ok: false,
                                    translations: [],
                                    missingLangs: [],
                                    error: "macOS 本地翻译失败：\(error.localizedDescription)"
                                )
                            )
                        }
                    } else {
                        let (ordered, err) = await runBatchViaHiddenHostingWindow(
                            srcCode: srcCode,
                            tgtCode: tgtCode,
                            texts: texts,
                            cleanupBox: cleanupBox
                        )
                        if let ordered = ordered {
                            produced = encodeResp(
                                NativeBatchResponse(ok: true, translations: ordered, missingLangs: [], error: nil)
                            )
                        } else {
                            produced = encodeResp(
                                NativeBatchResponse(
                                    ok: false,
                                    translations: [],
                                    missingLangs: [],
                                    error: err ?? "macOS 本地翻译失败"
                                )
                            )
                        }
                    }
                    #else
                    let (ordered, err) = await runBatchViaHiddenHostingWindow(
                        srcCode: srcCode,
                        tgtCode: tgtCode,
                        texts: texts,
                        cleanupBox: cleanupBox
                    )
                    if let ordered = ordered {
                        produced = encodeResp(
                            NativeBatchResponse(ok: true, translations: ordered, missingLangs: [], error: nil)
                        )
                    } else {
                        produced = encodeResp(
                            NativeBatchResponse(
                                ok: false,
                                translations: [],
                                missingLangs: [],
                                error: err ?? "macOS 本地翻译失败"
                            )
                        )
                    }
                    #endif
                case .supported:
                    let (installed, _) = await probeInstalledLanguages(allLangs)
                    var missing: [String] = []
                    if !installed.contains(srcCode) {
                        missing.append(srcCode)
                    }
                    if !installed.contains(tgtCode) && tgtCode != srcCode {
                        missing.append(tgtCode)
                    }
                    if missing.isEmpty {
                        missing = [srcCode, tgtCode]
                    }
                    produced = encodeResp(
                        NativeBatchResponse(
                            ok: false,
                            translations: [],
                            missingLangs: missing,
                            error: nil
                        )
                    )
                case .unsupported:
                    produced = encodeResp(
                        NativeBatchResponse(
                            ok: false,
                            translations: [],
                            missingLangs: [],
                            error: "当前系统暂不支持 \(srcCode) → \(tgtCode) 离线互译"
                        )
                    )
                @unknown default:
                    produced = encodeResp(
                        NativeBatchResponse(
                            ok: false,
                            translations: [],
                            missingLangs: [],
                            error: "未知的系统语言包状态"
                        )
                    )
                }

                lock.lock()
                outJson = produced
                lock.unlock()
                done()
            }
        }

        if !completed {
            cleanupBox.runAndClear()
        }

        lock.lock()
        let snapshot = outJson
        lock.unlock()
        return allocCString(snapshot)
    }
    #endif

    return allocCString("{\"ok\":false,\"translations\":[],\"missingLangs\":[],\"error\":\"当前系统版本不支持 Apple Translation 框架\"}")
}

private final class DownloadWindowCloseDelegate: NSObject, NSWindowDelegate {
    private let onClose: () -> Void
    init(onClose: @escaping () -> Void) {
        self.onClose = onClose
    }
    func windowWillClose(_ notification: Notification) {
        onClose()
    }
}

/// Presents a temporary native AppKit window hosting SwiftUI `.translationTask` + `prepareTranslation()`
/// so macOS pops its official system language pack download confirmation sheet.
/// Returns JSON `{ "ok": bool, "cancelled": bool, "error": string? }`.
@_cdecl("anchor_mac_translate_request_download_json")
public func anchor_mac_translate_request_download_json(
    _ srcPtr: UnsafePointer<CChar>?,
    _ tgtPtr: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar> {
    guard let srcPtr = srcPtr, let tgtPtr = tgtPtr else {
        return allocCString("{\"ok\":false,\"cancelled\":false,\"error\":\"参数无效\"}")
    }
    let srcCode = String(cString: srcPtr)
    let tgtCode = String(cString: tgtPtr)

    #if canImport(Translation)
    if #available(macOS 15.0, *) {
        let lock = NSLock()
        let cleanupBox = WindowCleanupBox()
        var settled = false
        var resultCode: Int32 = 1
        var resultErr: String? = nil

        let completed = waitWithRunLoopSafety(timeoutSeconds: 600.0) { done in
            DispatchQueue.main.async {
                if cleanupBox.isCancelled {
                    return
                }
                var helperWindow: NSWindow?
                var closeDelegate: DownloadWindowCloseDelegate?

                let closeHelperWindow: () -> Void = {
                    helperWindow?.delegate = nil
                    helperWindow?.orderOut(nil)
                    helperWindow?.close()
                    helperWindow = nil
                    closeDelegate = nil
                }

                let complete: @Sendable (Int32, String?) -> Void = { code, err in
                    DispatchQueue.main.async {
                        lock.lock()
                        if settled {
                            lock.unlock()
                            return
                        }
                        settled = true
                        resultCode = code
                        resultErr = err
                        lock.unlock()

                        closeHelperWindow()
                        done()
                    }
                }

                cleanupBox.register {
                    lock.lock()
                    settled = true
                    lock.unlock()
                    closeHelperWindow()
                }

                let rootView = DownloadSheetHostView(
                    sourceCode: srcCode,
                    targetCode: tgtCode,
                    onFinish: complete
                )
                let hosting = NSHostingController(rootView: rootView)
                let win = NSWindow(
                    contentRect: NSRect(x: 0, y: 0, width: 340, height: 156),
                    styleMask: [.titled, .closable],
                    backing: .buffered,
                    defer: false
                )
                let delegate = DownloadWindowCloseDelegate {
                    complete(2, "已取消下载")
                }
                win.delegate = delegate
                win.title = "Anchor · 下载本地翻译语言包"
                win.isReleasedWhenClosed = false
                win.level = .floating
                win.contentViewController = hosting
                win.center()
                helperWindow = win
                closeDelegate = delegate

                NSApp.activate(ignoringOtherApps: true)
                win.makeKeyAndOrderFront(nil)
            }
        }

        if !completed {
            cleanupBox.runAndClear()
            return allocCString("{\"ok\":false,\"cancelled\":false,\"error\":\"等待系统下载语言包超时\"}")
        }

        lock.lock()
        let codeSnapshot = resultCode
        let errSnapshot = resultErr
        lock.unlock()

        let resp = NativeDownloadResponse(
            ok: codeSnapshot == 0,
            cancelled: codeSnapshot == 2,
            error: errSnapshot
        )
        if let encoded = try? JSONEncoder().encode(resp),
           let jsonStr = String(data: encoded, encoding: .utf8)
        {
            return allocCString(jsonStr)
        }
        return allocCString("{\"ok\":false,\"cancelled\":false,\"error\":\"编码下载结果失败\"}")
    }
    #endif

    return allocCString("{\"ok\":false,\"cancelled\":false,\"error\":\"当前系统版本不支持 macOS 系统翻译语言包下载\"}")
}
