#!/usr/bin/env python3
"""Test the Compose base against a synthetic model served on its Linux Docker host."""
import argparse
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import threading
import time

MODEL = "fixture-host:latest"
REPLY = "Faro host fixture " + secrets.token_hex(16)


class ModelServer(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, content, mime):
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self):
        if self.path == "/api/tags":
            body = {"models": [{"model": MODEL}]}
        elif self.path == "/v1/models":
            body = {"data": [{"id": MODEL}]}
        else:
            return self.send_error(404)
        self.send(json.dumps(body).encode(), "application/json")

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            return self.send_error(404)
        length = int(self.headers.get("Content-Length", 0))
        if not 0 < length <= 4_000_000:
            return self.send_error(400)
        body = json.loads(self.rfile.read(length))
        if body.get("model") != MODEL:
            return self.send_error(400)
        chunk = {"choices": [{"index": 0, "delta": {"content": REPLY}, "finish_reason": "stop"}]}
        self.send(("data: " + json.dumps(chunk) + "\n\ndata: [DONE]\n\n").encode(), "text/event-stream")


# Use the same socket and API as the Linux window, from the newly started container.
WINDOW = r"""
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { request } from 'node:http'
import { setTimeout } from 'node:timers/promises'
const [model, reply] = process.argv.slice(1)
const { baseId } = JSON.parse(execFileSync('faro-server', ['status']))
const token = randomBytes(32).toString('hex')
const socketPath = process.env.XDG_DATA_HOME + '/faro/owner.sock'
async function api(method, path, payload) {
  const socket = await new Promise((done, fail) => {
    const req = request({ socketPath, method: 'CONNECT', path: '/local-chat',
      signal: AbortSignal.timeout(10_000), headers: { 'X-Faro-Window': token, 'X-Faro-Base': baseId } })
    req.on('error', fail).on('connect', (res, socket) => {
      if (res.statusCode === 200) done(socket)
      else { socket.destroy(); fail(Error('Window connection refused')) }
    }).end()
  })
  return new Promise((done, fail) => {
    const req = request({ method, path, createConnection: () => socket, signal: AbortSignal.timeout(10_000),
      headers: { origin: 'faro-app://localhost', authorization: 'Bearer ' + token, 'content-type': 'application/json', connection: 'close' } },
      async res => {
        try {
          let body = ''
          for await (const chunk of res) body += chunk
          assert.equal(res.statusCode, 200, method + ' ' + path)
          done(JSON.parse(body))
        } catch (error) { fail(error) }
      })
    req.on('error', fail).end(payload && JSON.stringify(payload))
  })
}
const catalog = () => api('GET', '/api/providers/local/catalog')
const found = (await catalog()).servers
assert.ok(found.some(s => s.id === 'ollama' && s.models.includes(model)))
assert.ok(!found.some(s => s.id === 'lmstudio' && s.models.includes(model)), 'host loopback is private to the host')
const agent = await api('POST', '/api/providers/local/select', { server: 'ollama', model })
assert.equal(agent.provider, 'local')
assert.equal(agent.model, model)
assert.equal((await catalog()).configuredServer, 'ollama')
// «Faro», the conversation that is always there.
const { id: faroId } = await api('GET', '/api/agents/' + agent.id + '/current')
assert.ok(faroId)
const messages = '/api/conversations/' + faroId + '/messages'
await api('POST', messages, { text: 'Di una frase de prueba.', requestId: 'host-fixture-chat' })
for (let i = 0; i < 40; i++) {
  if ((await api('GET', messages)).some(m => m.role === 'assistant' && m.content === reply)) break
  if (i === 39) throw Error('No response from the host model in the chat')
  await setTimeout(250)
}
"""


def check(image, platform):
    bridge_info = json.loads(subprocess.check_output(["ip", "-4", "-j", "addr", "show", "docker0"]))
    bridge = next(addr["local"] for addr in bridge_info[0]["addr_info"] if addr["scope"] == "global")
    deploy = Path(__file__).resolve().parent.parent / "deploy"
    with ExitStack() as stack:
        for address, port in [(bridge, 11434), ("127.0.0.1", 1234)]:
            server = stack.enter_context(ThreadingHTTPServer((address, port), ModelServer))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stack.callback(server.shutdown)
        scratch = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        override = scratch / "image.yaml"
        override.write_text("services:\n  faro:\n    image: ${FARO_TEST_IMAGE:?}\n    platform: ${FARO_TEST_PLATFORM:?}\n")
        env = os.environ | {"FARO_TEST_IMAGE": image, "FARO_TEST_PLATFORM": platform}
        command = ["docker", "compose", "-p", "faro-host-" + secrets.token_hex(6), "-f", str(deploy / "compose.yaml"), "-f", str(override)]

        def compose(*args, **kwargs):
            return subprocess.run([*command, *args], env=env, **kwargs)

        stack.callback(compose, "down", "--volumes", check=True, timeout=60)
        compose("up", "--no-build", "--detach", "--pull", "never", check=True, timeout=100)
        for _ in range(60):
            if compose("exec", "-T", "faro", "faro-server", "health", capture_output=True).returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError("The base did not start")
        compose("exec", "-T", "faro", "node", "--input-type=module", "-e", WINDOW, MODEL, REPLY, check=True, timeout=90)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    parser.add_argument("platform", choices=["linux/amd64", "linux/arm64"])
    args = parser.parse_args()
    check(args.image, args.platform)
    print(f"PASS {args.platform}: listed and selected a host model from Compose and received its reply in the chat.")
