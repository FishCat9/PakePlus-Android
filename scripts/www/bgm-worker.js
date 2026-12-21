/**
 * CineBook · Bangumi 中转（Cloudflare Worker）
 * 作用：手机浏览器直接连 api.bgm.tv 会被跨域拦掉，这个中转代你请求，再把允许跨域的头补上。
 * 不需要任何 API Key，Bangumi 是免 key 的公开接口。
 *
 * 部署：Cloudflare 控制台 → Workers & Pages → Create Worker → 把本文件全部内容粘进去 → Deploy
 * 然后把这个 Worker 的地址（形如 https://cinebook-bgm.你的子域.workers.dev）填到 App 设置页的「Bangumi 代理地址」。
 * 只放行 /v0/ 和 /search/ 两类路径，别的一律 404，防止被人当公共代理刷。
 */
const UPSTREAM = "https://api.bgm.tv";

export default {
  async fetch(request, env) {
    const origin = (env && env.ALLOWED_ORIGIN) || "*";
    const cors = {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type",
      "access-control-max-age": "86400"
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);
    if (!/^\/(v0|search)\//.test(url.pathname)) {
      return new Response(JSON.stringify({ error: "path not allowed" }), {
        status: 404,
        headers: { ...cors, "content-type": "application/json; charset=utf-8" }
      });
    }

    const headers = {
      "user-agent": "cinebook-worker/1.0 (personal CineBook library)",
      accept: "application/json"
    };
    if (request.method === "POST") headers["content-type"] = request.headers.get("content-type") || "application/json";

    let upstream;
    try {
      upstream = await fetch(UPSTREAM + url.pathname + url.search, {
        method: request.method,
        headers,
        body: request.method === "POST" ? await request.text() : undefined,
        cf: { cacheTtl: 300 }
      });
    } catch (error) {
      return new Response(JSON.stringify({ error: "upstream failed", detail: String(error) }), {
        status: 502,
        headers: { ...cors, "content-type": "application/json; charset=utf-8" }
      });
    }

    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status,
      headers: {
        ...cors,
        "content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
        "cache-control": "public, max-age=300"
      }
    });
  }
};
