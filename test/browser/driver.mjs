import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createBoardsServer } from "../../dist/src/server/create.js";

function connect(socket) {
  let sequence = 0;
  const pending = new Map();
  const exceptions = [];
  const listeners = new Map();
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") {
      exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    }
    const listener = listeners.get(message.method);
    if (listener) void listener(message.params).catch(error => exceptions.push(error.message));
    const reply = pending.get(message.id);
    if (reply) {
      pending.delete(message.id);
      reply(message.error, message.result);
    }
  });
  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Chromium did not answer ${method}.`));
      }, 5000);
      pending.set(id, (error, result) => {
        clearTimeout(timeout);
        if (error) reject(new Error(error.message));
        else resolve(result);
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  async function evaluate(expression, sessionId) {
    const response = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? expression);
    return response.result.value;
  }
  async function waitFor(expression, sessionId) {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await evaluate(expression, sessionId)) return;
      await delay(50);
    }
    throw new Error(`Browser condition timed out: ${expression}`);
  }
  const on = (method, listener) => listeners.set(method, listener);
  return { send, on, evaluate, waitFor, exceptions };
}

export async function withBrowser(chrome, scenario) {
  const temp = await realpath(tmpdir());
  const profile = await mkdtemp(join(temp, "boards-browser-"));
  const service = createBoardsServer({ data: ":memory:" });
  let processHandle;
  let socket;
  let launchFailure;

  async function debuggerEndpoint() {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (launchFailure) throw launchFailure;
      if (processHandle.exitCode !== null) throw new Error("Chromium exited before starting its debugger.");
      const file = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
      const port = Number(file.split("\n")[0]);
      if (port) {
        const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()).catch(() => []);
        const page = pages.find(page => page.type === "page");
        if (page) return page.webSocketDebuggerUrl;
      }
      await delay(50);
    }
    throw new Error("Chromium's debugger did not start.");
  }

  try {
    service.server.listen(0, "127.0.0.1");
    await once(service.server, "listening");
    processHandle = spawn(chrome, [
      "--headless", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
      "--remote-debugging-port=0", "--remote-allow-origins=*",
      "--no-first-run", `--user-data-dir=${profile}`, "about:blank",
    ], { windowsHide: true, stdio: "ignore" });
    processHandle.on("error", error => { launchFailure = error; });
    socket = new WebSocket(await debuggerEndpoint());
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const { send, on, evaluate, waitFor, exceptions } = connect(socket);
    await send("Runtime.enable");
    await send("Page.enable");
    const origin = `http://127.0.0.1:${service.server.address().port}`;
    await scenario({ origin, send, on, evaluate, waitFor });
    assert.deepEqual(exceptions, []);
  } finally {
    socket?.close();
    processHandle?.kill();
    await service.close();
    await delay(200);
    const directory = await realpath(profile);
    if (directory.startsWith(temp + sep + "boards-browser-")) {
      await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
}
