import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { PeerScope } from "@deepseek-ai/dsh-client-connection";

const MIME = new Map(Object.entries({
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
}));

const MISSING = ["ENOENT", "EISDIR", "ENOTDIR"];

export async function serveStatic(
  request: IncomingMessage, response: ServerResponse, pathname: string,
  distRoot: string, distIndex: string,
  renderIndex: (html: string, peer: PeerScope) => string, peer?: PeerScope,
) {
  const target = resolve(normalize(join(distRoot, decodeURIComponent(pathname))));

  if (target !== distRoot && !target.startsWith(distRoot + sep)) {
    response.writeHead(403);
    response.end();

    return;
  }

  let body: Buffer | string;
  let headers: OutgoingHttpHeaders;

  try {
    if (target === distRoot || target === distIndex) {
      if (!peer) {
        response.writeHead(403);
        response.end();

        return;
      }

      body = renderIndex(await readFile(distIndex, "utf8"), peer);
      headers = { "content-type": "text/html; charset=utf-8" };
    } else {
      body = await readFile(target);
      const etag = `W/"${createHash("sha1").update(body).digest("base64url")}"`;
      headers = {
        "cache-control": "no-cache",
        "content-type": MIME.get(extname(target)) ?? "application/octet-stream",
        etag,
      };

      if (request.headers["if-none-match"] === etag) {
        response.writeHead(304, headers);
        response.end();

        return;
      }
    }
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || !MISSING.includes(String(error.code))) throw error;
    response.writeHead(404);
    response.end();

    return;
  }

  response.writeHead(200, headers);
  response.end(request.method === "HEAD" ? undefined : body);
}
