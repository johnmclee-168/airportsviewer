/**
 * Minimal end-to-end toolkit: start servers, launch headless Google Chrome and
 * drive it over the Chrome DevTools Protocol (CDP) with Node's built-in
 * WebSocket. No browser-automation dependency is needed; Chrome itself is the
 * only requirement (CHROME_PATH overrides its location).
 *
 * Used by scripts/e2e-pagination.mjs.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const CHROME =
  process.env.CHROME_PATH ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "google-chrome");

/** Polls `url` until it answers (any status), or throws after `attempts` tries. */
export async function waitForHttp(url, attempts = 120) {
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetch(url);
    } catch {
      await sleep(250);
    }
  }
  throw new Error(`Timed out waiting for ${url}`);
}

/**
 * Spawns a long-running process in its own process group, so stop() also ends
 * any children it starts (e.g. `npx next start`). Output is discarded unless
 * E2E_VERBOSE is set.
 */
export function startProcess(command, args, env = {}) {
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: process.env.E2E_VERBOSE ? "inherit" : "ignore",
    detached: true,
  });
  return {
    stop() {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // already stopped
      }
    },
  };
}

/** Launches headless Chrome with a throwaway profile at a phone-sized window. */
export function launchChrome({ debugPort, width = 390, height = 844 }) {
  const profile = mkdtempSync(path.join(tmpdir(), "airports-e2e-"));
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      `--window-size=${width},${height}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  return {
    async close() {
      chrome.kill();
      await sleep(300);
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

/**
 * Connects to the first page target of a Chrome started with launchChrome().
 * Returns helpers to send CDP commands, listen to events, evaluate JavaScript
 * in the page and wait for conditions.
 */
export async function connectToPage(debugPort) {
  const targets = await (await waitForHttp(`http://127.0.0.1:${debugPort}/json`)).json();
  const ws = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener("open", resolve));

  let nextId = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    } else {
      for (const listener of listeners.get(message.method) ?? []) listener(message.params);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });

  const on = (method, listener) => {
    if (!listeners.has(method)) listeners.set(method, []);
    listeners.get(method).push(listener);
  };

  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? expression);
    return result.value;
  };

  /** Re-evaluates `expression` until it is truthy; returns false after `ms`. */
  const waitFor = async (expression, ms = 10_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await evaluate(expression)) return true;
      await sleep(50);
    }
    return false;
  };

  return { send, on, evaluate, waitFor, close: () => ws.close() };
}

/**
 * Records console.error calls and uncaught exceptions in the page, such as React
 * hydration errors ("Hydration failed…", or minified React error #418).
 * Call before Runtime.enable so nothing from the first load is missed.
 */
export function recordPageErrors(page) {
  const errors = [];
  const shorten = (text) => String(text).replace(/\s+/g, " ").slice(0, 200);
  page.on("Runtime.consoleAPICalled", ({ type, args }) => {
    if (type === "error") {
      errors.push(shorten(args.map((arg) => arg.value ?? arg.description ?? "").join(" ")));
    }
  });
  page.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
    errors.push(shorten(exceptionDetails.exception?.description ?? exceptionDetails.text));
  });
  return errors;
}

/** Records every request URL the page makes, and the bytes each response took on the wire. */
export function recordNetwork(page) {
  const requests = [];
  const byId = new Map();
  page.on("Network.requestWillBeSent", ({ requestId, request }) => {
    const entry = { url: request.url, bytes: null };
    byId.set(requestId, entry);
    requests.push(entry);
  });
  page.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => {
    const entry = byId.get(requestId);
    if (entry) entry.bytes = encodedDataLength;
  });
  return {
    /** Requests whose path (and query) starts with `prefix`, as path+query strings. */
    matching(prefix) {
      return requests
        .map((entry) => ({
          ...entry,
          path: new URL(entry.url).pathname + new URL(entry.url).search,
        }))
        .filter((entry) => entry.path.startsWith(prefix));
    },
    clear() {
      requests.length = 0;
      byId.clear();
    },
  };
}

/** Collects ✔/✘ results and prints them as it goes. */
export function createChecks() {
  const failures = [];
  return {
    failures,
    check(label, ok, detail = "") {
      console.log(`${ok ? "✔" : "✘"} ${label}${ok || !detail ? "" : `\n    ${detail}`}`);
      if (!ok) failures.push(label);
    },
  };
}
