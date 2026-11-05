// Runs one plugin (blueprint §11) inside a worker thread, in a vm context that has no Node APIs: no require,
// no process, no file system, and no eval/new Function. The plugin's only way out is the small set of helpers
// defined below, which talk to the main thread in strings: fetch (checked against the plugin's allowed hosts
// there), console and sleep.
//
// Nothing from this realm is handed to plugin code, so it can't climb .constructor chains back to Node:
// the one host function is captured by the bootstrap and removed before the plugin runs, it only ever
// receives strings, and it answers through callbacks created inside the context.
//
// Plain JavaScript on purpose: workers start without the TypeScript loader.
import { parentPort, workerData } from "node:worker_threads";
import vm from "node:vm";

const { id, source, filename } = workerData;
let nextRequest = 0;
/** Requests waiting for the main thread, by id → callback inside the context. */
const waiting = new Map();

/** The bridge: plugin side → this worker → main thread. Takes a JSON string and a context-side callback. */
function host(json, reply) {
  const request = JSON.parse(String(json));
  if (request.type === "sleep") {
    setTimeout(() => reply("{}"), Math.max(0, Math.min(60_000, Number(request.ms) || 0)));
    return;
  }
  if (request.type === "log") {
    parentPort.postMessage({ type: "log", level: String(request.level), message: String(request.message).slice(0, 2000) });
    return;
  }
  const requestId = ++nextRequest;
  waiting.set(requestId, reply);
  parentPort.postMessage({ type: "host", requestId, request });
}

// Everything plugins can use, defined inside the context so its objects belong to the context.
const BOOTSTRAP = `
"use strict";
(() => {
  const host = globalThis.__host;
  delete globalThis.__host;
  const ask = (request) =>
    new Promise((resolve, reject) =>
      host(JSON.stringify(request), (json) => {
        const r = JSON.parse(json);
        if (r.error) reject(new Error(r.error));
        else resolve(r.value);
      }),
    );

  class Headers {
    constructor(init) {
      this.map = {};
      if (init) for (const [k, v] of init instanceof Headers ? init.entries() : Object.entries(init)) this.set(k, v);
    }
    set(k, v) { this.map[String(k).toLowerCase()] = String(v); }
    get(k) { const v = this.map[String(k).toLowerCase()]; return v === undefined ? null : v; }
    has(k) { return String(k).toLowerCase() in this.map; }
    entries() { return Object.entries(this.map); }
    forEach(fn) { for (const [k, v] of this.entries()) fn(v, k, this); }
  }

  class URLSearchParams {
    constructor(init) {
      this.list = [];
      if (typeof init === "string") {
        for (const part of init.replace(/^\\?/, "").split("&").filter(Boolean)) {
          const [k, v = ""] = part.split("=");
          this.list.push([decodeURIComponent(k.replace(/\\+/g, " ")), decodeURIComponent(v.replace(/\\+/g, " "))]);
        }
      } else if (init) {
        for (const [k, v] of Array.isArray(init) ? init : Object.entries(init)) this.list.push([String(k), String(v)]);
      }
    }
    append(k, v) { this.list.push([String(k), String(v)]); }
    set(k, v) { this.list = this.list.filter(([x]) => x !== k); this.append(k, v); }
    get(k) { const e = this.list.find(([x]) => x === k); return e ? e[1] : null; }
    has(k) { return this.list.some(([x]) => x === k); }
    delete(k) { this.list = this.list.filter(([x]) => x !== k); }
    entries() { return this.list.slice(); }
    toString() { return this.list.map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&"); }
  }

  const fetch = async (url, init = {}) => {
    const body = init.body == null ? null : typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : String(init.body);
    const headers = init.headers instanceof Headers ? Object.fromEntries(init.headers.entries()) : { ...(init.headers || {}) };
    if (init.body instanceof URLSearchParams && !Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) {
      headers["content-type"] = "application/x-www-form-urlencoded";
    }
    const r = await ask({ type: "fetch", url: String(url), method: String(init.method || "GET").toUpperCase(), headers, body });
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      statusText: r.statusText,
      url: r.url,
      redirected: false,
      headers: new Headers(r.headers),
      text: async () => r.body,
      json: async () => JSON.parse(r.body),
    };
  };

  const log = (level) => (...args) =>
    host(JSON.stringify({ type: "log", level, message: args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") }), () => {});

  Object.assign(globalThis, {
    fetch,
    Headers,
    URLSearchParams,
    console: { log: log("info"), info: log("info"), warn: log("warn"), error: log("error"), debug: log("debug") },
    sleep: (ms) => ask({ type: "sleep", ms }),
    setTimeout: (fn, ms) => { ask({ type: "sleep", ms }).then(() => fn()); },
    module: { exports: {} },
  });
  globalThis.exports = globalThis.module.exports;

  // The worker calls this to run a plugin method; arguments and results cross as JSON strings.
  return async (method, argsJson) => {
    try {
      const fn = globalThis.module.exports[method];
      if (typeof fn !== "function") return JSON.stringify({ error: "The plugin has no " + method + "() function", missing: true });
      const value = await fn.apply(globalThis.module.exports, JSON.parse(argsJson));
      return JSON.stringify({ value: value === undefined ? null : value });
    } catch (err) {
      return JSON.stringify({ error: String((err && err.message) || err || "Unknown error").slice(0, 500) });
    }
  };
})()
`;

// The global object must not come from this realm: with a plain {} here, globalThis.constructor would be
// this realm's Object, and its .constructor this realm's Function (which can reach process). A prototype-less
// object leaves only the context's own intrinsics, whose Function can't compile strings.
const context = vm.createContext(Object.create(null), {
  name: `plugin:${id}`,
  codeGeneration: { strings: false, wasm: false },
});
context.__host = host;
const invoke = vm.runInContext(BOOTSTRAP, context, { filename: "hivelive-bootstrap.js" });

try {
  // Top-level code gets 5 s; calls are timed by the main thread (which terminates the worker if they hang).
  vm.runInContext(source, context, { filename, timeout: 5_000 });
  parentPort.postMessage({ type: "ready", methods: Object.keys(context.module.exports ?? {}).filter((k) => typeof context.module.exports[k] === "function") });
} catch (err) {
  parentPort.postMessage({ type: "load-error", message: String(err?.message ?? err).slice(0, 500) });
}

parentPort.on("message", async (m) => {
  if (m.type === "host-reply") {
    const reply = waiting.get(m.requestId);
    waiting.delete(m.requestId);
    reply?.(String(m.json));
  } else if (m.type === "call") {
    const out = await invoke(String(m.method), String(m.argsJson));
    parentPort.postMessage({ type: "result", callId: m.callId, json: String(out) });
  }
});
