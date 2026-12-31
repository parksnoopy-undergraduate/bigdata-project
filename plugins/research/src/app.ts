import { createRequire } from "node:module";
import { Socket } from "node:net";
import { dirname, join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import * as FrontendStatic from "@deepseek-ai/dsh-host-frontend-static";
import type { WebEntryUrl } from "@deepseek-ai/dsh-host-webserver";
import type {} from "@deepseek-ai/dsh-client-connection";
import type { WebStartupValues } from "@deepseek-ai/dsh-web-app/startup";
import { applyStudy, root } from "./study.js";
import { applyReading } from "./reading.js";
import { serveStatic } from "./static.js";

export const name = "paper-experiment";
export const inject = ["webServer","llm","connection","connection.authentication","webStartup","sessionController","agents","sessions","tools","subprocess"];

declare module "@deepseek-ai/cordis" { interface Context { webStartup: WebStartupValues; } }

function localBrowser(socket: Socket, headers: Readonly<Record<string, string | readonly string[] | undefined>>, method?: string, url?: string) {
  if (socket.remoteAddress !== "127.0.0.1" || socket.localAddress !== "127.0.0.1") return false;

  if (headers.host !== `127.0.0.1:${socket.localPort}` && headers.host !== `localhost:${socket.localPort}`) return false;

  if (Object.keys(headers).some(name => /^(?:forwarded$|via$|x-forwarded-|x-real-ip$)/iu.test(name))) return false;

  // Chromium omits Fetch Metadata on WebSocket handshakes. Require a
  // matching browser Origin on the local DSH transport, not other upgrades.
  if (headers.upgrade !== undefined) {
    return method === "GET" && headers.upgrade === "websocket" && headers.origin === `http://${headers.host}` &&
      !!url && new URL(url, "http://localhost").pathname === "/api/remote.mux";
  }

  const navigation = headers["sec-fetch-site"] === "none" && headers["sec-fetch-mode"] === "navigate"
    && headers["sec-fetch-dest"] === "document" && method === "GET";

  return navigation || headers["sec-fetch-site"] === "same-origin";
}

export function apply(ctx: Context, config: { workspace?: string } = {}) {
  // DSH's pairing page at / drops socket metadata. Use the protected index
  // route for direct navigation only; leave launch tokens and pairing alone.
  ctx.on("webserver/request", async (request, _response, next) => {
    if (request.url === "/" && request.method === "GET" && localBrowser(request.socket, request.headers, request.method)) {
      request.url = "/index.html";
    }

    await next();
  });
  ctx.connection.authentication.register({ authenticate({ socket, headers, method, url }) {
    if (socket instanceof Socket && !(headers instanceof Headers) && localBrowser(socket, headers, method, url)) return ctx.connection.browserPeer;
  } });
  ctx.provide("webApp",{getAdvertisedUrl:()=>ctx.webStartup.publicUrl ?? ctx.webServer.getOrigin()});
  ctx.plugin(FrontendStatic,{distIndex:join(process.env.RESEARCH_UI_DIST ?? join(root,"ui/dist"),"index.html")});
  applyStudy(ctx, config.workspace);
  applyReading(ctx, config.workspace ?? root);
  const nativeIndex=join(dirname(createRequire(import.meta.url).resolve("@deepseek-ai/dsh-web-frontend/package.json")),"dist/index.html");

  for(const route of [{kind:"exact",path:"/agent"},{kind:"prefix",path:"/dsh-static"}] as const) ctx.effect(()=>ctx.webServer.register({...route,auth:route.kind==="exact"?"required":"anonymous",handler:async(request,response,peer)=>{
    if(request.method!=="GET" && request.method!=="HEAD") {
      response.writeHead(405);
      response.end();

      return;
    }

    const path=route.kind==="exact" ? "/index.html" : decodeURIComponent(new URL(request.url ?? "/","http://localhost").pathname.slice(route.path.length));

    await serveStatic(request,response,path,dirname(nativeIndex),nativeIndex,(html,pagePeer)=>ctx.webServer.renderIndex(html.replaceAll('="./','="./dsh-static/'),pagePeer).replace(/<head(?:\s[^>]*)?>/i,head=>`${head}<base href="${route.kind==="exact" ? "./" : "../"}">`),peer);
  }}));
  // Replacing web-runtime also transfers its authenticated startup handoff.
  void ctx.get("loader")?.await().then(() => {
    const url = ctx.webStartup.publicUrl ?? ctx.webServer.getOrigin();
    const announced = new URL(url);

    if (announced.hostname === "0.0.0.0") announced.hostname = "127.0.0.1";
    const entries: WebEntryUrl[] = [];

    ctx.emit(ctx.webServer, "webserver/entry-url", announced.href, entries);

    for (const entry of entries) if (entry.open) console.log(`${entry.label}: ${entry.url}`);
  });
}
