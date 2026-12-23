"""Exercise a newly installed Faro desktop and local model on a disposable Linux display."""
import contextlib
import http.server
import json
import os
from pathlib import Path
import runpy
import secrets
import shlex
import sqlite3
import subprocess
import tempfile
import threading
import time


class TestModel(http.server.BaseHTTPRequestHandler):
    model = "faro-desktop-test"

    def log_message(self, *_):
        pass

    def deliver(self, content_type, body):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path != "/v1/models":
            return self.send_error(404)
        self.deliver("application/json", json.dumps({"data": [{"id": self.model, "object": "model"}]}).encode())

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            return self.send_error(404)
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        incoming = json.dumps([m.get("content") for m in data.get("messages", []) if m.get("role") == "user"])
        sent_by_test = "Linux draft " in incoming
        answer = "The Linux desktop chat reached its local test model." if sent_by_test else "Welcome from the local test model."
        metadata = {"id": "desktop-test", "model": self.model, "created": int(time.time())}
        if data.get("stream"):
            chunks = [dict(metadata, choices=[{"index": 0, "delta": {"role": "assistant", "content": answer}, "finish_reason": None}]),
                      dict(metadata, choices=[{"index": 0, "delta": {}, "finish_reason": "stop"}])]
            body = "".join("data: " + json.dumps(chunk) + "\n\n" for chunk in chunks) + "data: [DONE]\n\n"
            self.deliver("text/event-stream", body.encode())
        else:
            payload = dict(metadata, choices=[{"index": 0, "message": {"role": "assistant", "content": answer}, "finish_reason": "stop"}])
            self.deliver("application/json", json.dumps(payload).encode())


def check_mobile_settings(wait, evaluate, network, db_path):
    # Begin with a device in this disposable base so the summary must read the live device list.
    with sqlite3.connect(db_path) as db:
        db.execute("INSERT INTO devices (id,name,platform,token_hash,created_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP)",
                   ("linux-settings-fixture", "Android Faro QA", "android", secrets.token_hex(32)))
    evaluate("window.dispatchEvent(new Event('faro:open-settings'))")
    row = "[...document.querySelectorAll('.aj-entry')].find(e=>e.innerText.includes('Android Faro QA'))"
    wait(lambda: evaluate(f"(() => {{const e={row}; if (!e) return false; e.click(); return true}})()"),
         "Settings did not show the paired Android device")
    wait(lambda: evaluate("!!document.querySelector('.aj-go')"), "Mobile settings did not open")
    evaluate("document.querySelector('.aj-go').click(); true")
    sign_in = ".aj-form-do button.btn.primary"
    qr = ".aj-qr svg path"
    def present(selector):
        return evaluate("!!document.querySelector(" + json.dumps(selector) + ")")
    wait(lambda: present(sign_in), "Base sign-in was missing from the Linux pairing screen")
    network({"type": "running", "dnsName": "first.example.ts.net"})
    wait(lambda: present(qr), "The open pairing screen did not respond to the network joining")
    evaluate(f"window.previousPairingPath=document.querySelector('{qr}').getAttribute('d'); true")
    network({"type": "running", "dnsName": "second.example.ts.net"})
    wait(lambda: evaluate(f"!!document.querySelector('{qr}') && document.querySelector('{qr}').getAttribute('d')!==window.previousPairingPath"),
         "Changing the base address did not replace the QR code")
    network({"type": "needs_login", "authURL": "https://login.tailscale.com/a/fixture"})
    wait(lambda: present(sign_in) and not present(qr), "Signing out left a QR on screen")
    evaluate("document.querySelector('.aj-head button:last-child').click(); true")
    wait(lambda: not present(".aj-sheet"), "Closing settings did not return to the chat")


def exercise(root):
    # All service credentials, profiles, chats and drafts belong to this temporary base.
    os.environ.update(HOME=str(root), XDG_DATA_HOME=str(root / "data"), XDG_CONFIG_HOME=str(root / "config"),
                      XDG_CACHE_HOME=str(root / "cache"), FARO_PORT="0", FARO_TAILNET_HOSTNAME="faro-desktop-qa",
                      FARO_WORK_DIR=str(root / "work"))
    # Local chat also works before joining a private network. Keep this test entirely offline.
    tunnel = root / "offline-tunnel"
    events = root / "tunnel-events"
    def network(event):
        with events.open("a") as stream:
            stream.write(json.dumps(event) + "\n")
    network({"type": "needs_login", "authURL": "https://login.tailscale.com/a/fixture"})
    tunnel.write_text("#!/bin/sh\nexec tail -n +1 -f " + shlex.quote(str(events)) + "\n")
    tunnel.chmod(0o700)
    os.environ["FARO_TSNET_BIN"] = str(tunnel)
    faro = runpy.run_path("/usr/bin/faro-base", run_name="faro_base")
    Gtk, GLib, Gio = (faro[key] for key in ("Gtk", "GLib", "Gio"))
    context = GLib.MainContext.default()
    chat = None

    def wait(check, description, seconds=35, *, expect_retry=False):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            while context.iteration(False):
                pass
            if chat is not None and not expect_retry and chat.get_child() == chat.retry:
                cause = "WebKit renderer" if chat.reload_needed else "local chat transport"
                raise RuntimeError(f"The {cause} stopped before the check finished. {description}")
            result = check()
            if result:
                return result
            time.sleep(0.04)
        raise TimeoutError(description)

    app = Gtk.Application(application_id="com.luumlabs.Faro.Base.ChatTest", flags=Gio.ApplicationFlags.NON_UNIQUE)
    app.register(None)
    with (root / "server.log").open("w") as log, contextlib.ExitStack() as stack:
        def start():
            process = subprocess.Popen(["faro-server", "serve"], stdout=log, stderr=log)
            def stop():
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=20)
            stack.callback(stop)
            wait(lambda: faro["owner_path"]().is_socket(), "The local service did not start")
            return stop

        stop = start()
        manager = faro["BaseWindow"](app)
        manager.present()
        stack.callback(manager.close)
        wait(lambda: manager.open_chat.get_visible(), "The manager did not offer local chat while offline")
        manager.open_chat.emit("clicked")
        chat = wait(lambda: manager.chat, "The shared chat window did not open")

        def evaluate(script):
            result = []
            def done(view, task):
                try:
                    result.append(view.evaluate_javascript_finish(task).to_boolean())
                except GLib.Error:
                    result.append(False)
            chat.web.evaluate_javascript(script, -1, None, None, None, done)
            wait(lambda: result, "WebKit did not answer")
            return result[0]

        def click(selector):
            expr = json.dumps(selector)
            wait(lambda: evaluate(f"(() => {{let e=document.querySelector({expr}); if(!e || e.disabled) return false; e.click(); return true}})()"),
                 "Missing control " + selector)

        def enter(selector, value, element):
            expr = json.dumps(selector)
            wait(lambda: evaluate(f"(() => {{let e=document.querySelector({expr}); if (!e || e.disabled || !e.getClientRects().length) return false;"
                                  f"Object.getOwnPropertyDescriptor({element}.prototype, 'value').set.call(e,{json.dumps(value)});"
                                  "e.dispatchEvent(new Event('input',{bubbles:true})); return true})()"), "Missing field " + selector)

        # Use the first-run UI and the model that real onboarding discovers on loopback.
        click(".wl-step .wl-go")
        enter(".wl-name", "Faro QA", "HTMLInputElement")
        click(".wl-form .wl-go")
        wait(lambda: evaluate("'faroLinux' in window && document.querySelector('.wl-ways .aj-go')?.textContent.includes('Faro desktop test')"),
             "Local model did not appear during onboarding")
        click(".wl-ways .aj-go")
        click("button.place:nth-of-type(2)")
        wait(lambda: evaluate("!!document.querySelector('form.composer')"), "The welcome did not open the chat")
        db_path = root / "data/faro/faro.db"
        check_mobile_settings(wait, evaluate, network, db_path)
        # The web view and GTK poll independently. An earlier running state can still
        # be on screen after the web view observes sign-out.
        wait(lambda: manager.state == "needs_login", "The base manager did not detect sign-out")
        network({"type": "running", "dnsName": "first.example.ts.net"})
        wait(lambda: manager.state == "running" and "first.example.ts.net" in manager.addresses,
             "The base manager did not detect the current sign-in")
        manager.action.emit("clicked")
        wait(lambda: manager.pair_window, "The base manager did not offer a QR")
        network({"type": "running", "dnsName": "second.example.ts.net"})
        wait(lambda: not manager.pair_window, "The base manager kept showing a QR with the old address")
        field = ".app:not([data-reconnecting]) form.composer textarea:not(:disabled)"
        text = "Linux draft " + secrets.token_hex(8)
        enter(field, text, "HTMLTextAreaElement")
        wait(lambda: evaluate("!!document.querySelector('form.composer button.send:not(:disabled)')"), "Draft was not ready")
        stop()
        # The cached chat stays hers while the link is not confirmed: the app is marked, the field keeps her draft
        # and Send stays on (a message sent meanwhile waits for the link: ui/src/api/link.ts).
        wait(lambda: evaluate("!!document.querySelector('.app[data-reconnecting] form.composer textarea')"),
             "The offline chat did not show the interrupted connection")
        text += " edited offline"
        enter("form.composer textarea:not(:disabled)", text, "HTMLTextAreaElement")
        start()
        wait(lambda: evaluate("document.querySelector('form.composer textarea')?.value===" + json.dumps(text)), "The restart lost the draft")
        wait(lambda: evaluate("!!document.querySelector('.app:not([data-reconnecting]) form.composer button.send:not(:disabled)')"),
             "The chat did not reconnect after the base restarted")
        click("form.composer button.send")
        def recorded():
            with sqlite3.connect(db_path) as db:
                count = db.execute("SELECT COUNT(*) FROM messages WHERE role='user' AND content=?", (text,)).fetchone()[0]
                answers = db.execute("SELECT COUNT(*) FROM messages WHERE role='assistant' AND content LIKE ? AND rowid > "
                                     "(SELECT rowid FROM messages WHERE role='user' AND content=? LIMIT 1)",
                                     ("%reached its local test model%", text)).fetchone()[0]
                return count == 1 and answers > 0
        wait(recorded, "A single sent message and the local model's reply did not reach SQLite")
        wait(lambda: evaluate("document.querySelector('form.composer textarea')?.value==='' && "
                              "document.body.innerText.includes('reached its local test model')"), "The reply did not appear")
        # A renderer crash leaves the base running. Use the real recovery button and
        # check the reopened conversation against SQLite before leaving the fixture.
        chat.web.terminate_web_process()
        wait(lambda: chat.reload_needed and chat.get_child() == chat.retry,
             "The renderer stopped without offering to reopen the chat", expect_retry=True)
        chat.retry.emit("clicked")
        wait(lambda: evaluate("!!document.querySelector('.app:not([data-reconnecting]) form.composer') && "
                              "document.body.innerText.includes('reached its local test model')"),
             "Reopening the renderer did not restore the connected conversation")
        assert recorded(), "Renderer recovery changed or duplicated the sent message"
        print("PASS: GTK/WebKit onboarding, paired device, live network and QR, restart, draft, single send, reply and renderer recovery", flush=True)


if __name__ == "__main__":
    # WebKit's own processes may still be writing their cache there as it is emptied: what is left goes with the machine.
    with tempfile.TemporaryDirectory(prefix="faro-chat-", ignore_cleanup_errors=True) as scratch, http.server.ThreadingHTTPServer(("127.0.0.1", 11434), TestModel) as model:
        thread = threading.Thread(target=model.serve_forever, daemon=True)
        thread.start()
        try:
            exercise(Path(scratch))
        finally:
            model.shutdown()
            thread.join()
