/**
 * CineBook TMDB 代理（Cloudflare Worker）
 * 只开放三个只读接口：/health、/search、/movie/{id}、/tv/{id}，以及海报 /img/{size}/{file}
 * Key 只放在 Worker 的环境变量里，手机端不接触。
 *
 * 环境变量（Settings → Variables and Secrets）：
 *   TMDB_KEY   必填，v3 API Key 或 v4 Read Access Token（eyJ 开头）
 *   TMDB_LANG  选填，默认 zh-CN
 *   ALLOWED_ORIGIN 选填，默认 *（想让只有你自己的站点能调，就填你的站点地址）
 */

const TMDB_BASE = "https://api.themoviedb.org/3";
const IMAGE_BASE = "https://image.tmdb.org/t/p";
const IMAGE_SIZES = new Set(["w92", "w154", "w185", "w200", "w300", "w342", "w500", "w780", "w1280", "original"]);

export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
      "Access-Control-Allow-Methods": "GET,OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Max-Age": "86400"
    };
    const json = (body, status = 200) => new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method_not_allowed" }, 405);

    const key = String(env.TMDB_KEY || "").trim();
    const lang = String(env.TMDB_LANG || "zh-CN").trim() || "zh-CN";
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/health") return json({ ok: true, hasKey: Boolean(key) });

    /* 海报：https://你的worker/img/w500/abc.jpg */
    if (path.startsWith("/img/")) {
      const rest = path.slice(5);
      const [size, ...fileParts] = rest.split("/");
      const file = fileParts.join("/");
      if (!IMAGE_SIZES.has(size) || !file) return json({ error: "bad_image_path" }, 400);
      const upstreamImage = await fetch(`${IMAGE_BASE}/${size}/${file}`);
      if (!upstreamImage.ok) return json({ error: "image_not_found", status: upstreamImage.status }, upstreamImage.status);
      const headers = new Headers(cors);
      headers.set("content-type", upstreamImage.headers.get("content-type") || "image/jpeg");
      headers.set("cache-control", "public, max-age=86400");
      return new Response(upstreamImage.body, { status: 200, headers });
    }

    if (!key) return json({ error: "missing_key", message: "Worker 没有配置 TMDB_KEY" }, 500);

    /* 调 TMDB */
    const call = async (tmdbPath, params = {}) => {
      const target = new URL(`${TMDB_BASE}${tmdbPath}`);
      target.searchParams.set("language", lang);
      if (!key.startsWith("eyJ")) target.searchParams.set("api_key", key);
      Object.entries(params).forEach(([name, value]) => {
        if (value !== undefined && value !== null && value !== "") target.searchParams.set(name, value);
      });
      const response = await fetch(target.toString(), {
        headers: key.startsWith("eyJ")
          ? { Authorization: `Bearer ${key}`, accept: "application/json" }
          : { accept: "application/json" }
      });
      return response;
    };

    try {
      /* 搜索：/search?q=xxx&page=1 */
      if (path === "/search") {
        const query = String(url.searchParams.get("q") || url.searchParams.get("query") || "").trim();
        if (!query) return json({ error: "missing_query" }, 400);
        const page = String(url.searchParams.get("page") || "1");
        const upstream = await call("/search/multi", { query, page, include_adult: "false" });
        if (!upstream.ok) return json({ error: "tmdb_error", status: upstream.status }, upstream.status);
        const data = await upstream.json();
        /* 只回前端要用的字段，顺手把电视/电影的差异抹平 */
        const results = (data.results || [])
          .filter((item) => item.media_type === "movie" || item.media_type === "tv")
          .map((item) => ({
            id: item.id,
            media_type: item.media_type,
            title: item.title || item.name || "",
            original_title: item.original_title || item.original_name || "",
            date: item.release_date || item.first_air_date || "",
            overview: item.overview || "",
            poster_path: item.poster_path || "",
            vote_average: item.vote_average || 0
          }));
        return json({ page: data.page || 1, total_pages: data.total_pages || 1, results });
      }

      /* 详情：/movie/{id}?credits=1 或 /tv/{id} */
      const detailMatch = path.match(/^\/(movie|tv)\/(\d+)$/);
      if (detailMatch) {
        const [, mediaType, id] = detailMatch;
        const withCredits = String(url.searchParams.get("credits") || "") === "1";
        const upstream = await call(
          `/${mediaType}/${id}`,
          mediaType === "movie" && withCredits ? { append_to_response: "credits" } : {}
        );
        if (upstream.status === 404) return json({ error: "not_found" }, 404);
        if (!upstream.ok) return json({ error: "tmdb_error", status: upstream.status }, upstream.status);
        const data = await upstream.json();
        return json({
          id: data.id,
          media_type: mediaType,
          title: data.title || data.name || "",
          original_title: data.original_title || data.original_name || "",
          date: data.release_date || data.first_air_date || "",
          overview: data.overview || "",
          poster_path: data.poster_path || "",
          vote_average: data.vote_average || 0,
          countries: (data.production_countries || []).map((row) => row.name).filter(Boolean)
            .concat((data.origin_country || []).filter((code) => !(data.production_countries || []).length)),
          directors: mediaType === "movie"
            ? ((data.credits?.crew || []).filter((person) => person.job === "Director").map((person) => person.name))
            : ((data.created_by || []).map((person) => person.name)),
          runtime: data.runtime || (Array.isArray(data.episode_run_time) ? data.episode_run_time[0] : 0) || 0
        });
      }

      return json({ error: "not_found_route", allowed: ["/health", "/search?q=", "/movie/{id}", "/tv/{id}", "/img/{size}/{file}"] }, 404);
    } catch (error) {
      return json({ error: "upstream_failed", message: String(error?.message || error) }, 502);
    }
  }
};
