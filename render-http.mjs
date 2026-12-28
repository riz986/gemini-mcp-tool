// Render entry point: the MCP server itself speaks stdio (dist/index.js),
// so this bridge binds the port Render expects, serves /health, and
// forwards JSON-RPC POSTs to /mcp into the child process over stdio.
import { createServer } from "node:http";
import { spawn } from "node:child_process";

const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || "0.0.0.0";
const authToken = process.env.MCP_AUTH_TOKEN || "";

let child = null;
let buffer = "";
let nextId = 1;
const pending = new Map();

function startChild() {
  child = spawn(process.execPath, ["dist/index.js"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        console.error("non-JSON from MCP server:", line);
        continue;
      }
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        clearTimeout(waiter.timer);
        waiter.resolve({ ...message, id: waiter.originalId });
      }
    }
  });
  child.on("exit", (code, signal) => {
    console.error(`MCP server exited code=${code} signal=${signal}`);
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("MCP server exited"));
    }
    pending.clear();
    child = null;
  });
  return child;
}

function sendToChild(message) {
  if (!child) startChild();
  if (message.id === undefined || message.id === null) {
    child.stdin.write(JSON.stringify(message) + "\n");
    return Promise.resolve(null);
  }
  const internalId = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(internalId);
      reject(new Error("Timed out waiting for MCP server"));
    }, 120000);
    pending.set(internalId, { resolve, reject, timer, originalId: message.id });
    child.stdin.write(JSON.stringify({ ...message, id: internalId }) + "\n");
  });
}

function reply(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body === null ? "" : JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
    reply(res, 200, { status: "ok", service: "gemini-mcp-tool", mcp: "/mcp" });
    return;
  }
  if (url.pathname !== "/mcp") {
    reply(res, 404, { error: "not found" });
    return;
  }
  if (req.method !== "POST") {
    reply(res, 405, { error: "POST JSON-RPC to /mcp" });
    return;
  }
  if (!authToken) {
    reply(res, 503, { error: "Set MCP_AUTH_TOKEN in Render environment to enable /mcp" });
    return;
  }
  if (req.headers.authorization !== `Bearer ${authToken}`) {
    reply(res, 401, { error: "unauthorized" });
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    reply(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  try {
    const response = await sendToChild(message);
    if (response === null) reply(res, 202, null);
    else reply(res, 200, response);
  } catch (error) {
    reply(res, 502, {
      jsonrpc: "2.0",
      id: message.id ?? null,
      error: { code: -32000, message: String(error.message || error) },
    });
  }
});

startChild();
server.listen(port, host, () => {
  console.log(`gemini-mcp-tool listening on ${host}:${port}`);
});
