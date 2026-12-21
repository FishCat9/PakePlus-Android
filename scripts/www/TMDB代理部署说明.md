# TMDB 代理部署说明（Cloudflare Worker）

手机直连 `api.themoviedb.org` 会超时，所以 CineBook 不再直连，改成走你自己的代理。
Key 只放在 Worker 的环境变量里，**手机和 CineBook 都不保存 Key**。

代理只开放这几个只读接口，别的路径一律 404：

| 接口 | 作用 |
| --- | --- |
| `GET /health` | 探活，设置页「测试连接」用 |
| `GET /search?q=片名` | 搜索电影/剧集 |
| `GET /movie/{id}?credits=1` | 电影详情（导演） |
| `GET /tv/{id}` | 剧集详情（创作者） |
| `GET /img/{size}/{文件}` | 海报，例如 `/img/w500/abc.jpg` |

海报也走代理，是因为 `image.tmdb.org` 在国内同样连不上。

---

## 一、部署（约 5 分钟，免费）

1. 打开 https://dash.cloudflare.com → 注册/登录 → 左边选 **Workers & Pages**。
2. 点 **Create** → **Start with Hello World!**（模板选谁都行）→ **Deploy**。
3. 部署完点 **Edit code**，把编辑器里默认的代码全删掉，粘贴包里的 `tmdb-worker.js` 全文 → **Deploy**。
4. 回到这个 Worker 的 **Settings → Variables and Secrets**，加一个变量：
   - 名称 `TMDB_KEY`，值填你的 TMDB Key（v3 API Key 或 v4 Read Access Token 都行），类型选 **Secret**（加密）。
   - 可选：`TMDB_LANG` = `zh-CN`（默认就是它），`ALLOWED_ORIGIN` = 你的站点地址（默认 `*`，允许任何来源）。
   - 改完 **Save and Deploy**，否则不生效。
5. 复制 Worker 的访问地址，形如：
   ```
   https://cinebook-tmdb.你的子域.workers.dev
   ```

## 二、填进 CineBook

1. 打开 CineBook → 设置 → **TMDB 搜索** → 代理地址填上面那个地址（末尾带不带 `/` 都行）。
2. 点 **测试连接**：成功会提示「连接成功，已保存」。
   - 提示「代理能连上，但没配 TMDB_KEY」→ 第 4 步的变量名写错或没重新部署。
   - 提示「连不上代理」→ 地址抄错，或 Worker 没部署成功。
3. 之后新建条目页右上角的搜索图标就能用了。

## 三、自检（可选）

浏览器直接打开 `https://你的地址/health`，应返回：

```json
{"ok":true,"hasKey":true}
```

## 四、手机端表现

- 每次搜索/导入最多重试 3 次，单次超时 12 秒，失败会显示原因。
- 失败了不用等：弹窗里有 **手动添加**，填标题、类型、年份、简介、海报地址，一样能填进表单。
- 代理地址留空时，TMDB 搜索不可用，新建条目仍可手动添加，其它功能不受影响。

## 五、注意事项

- 这个代理谁拿到地址都能调（除非你设了 `ALLOWED_ORIGIN`），但只能搜 TMDB、看海报，碰不到你的 CineBook 数据。
- 免费额度每天 10 万次请求，个人用完全够。
- 换 Key 只改 Worker 变量，CineBook 这边什么都不用动。
- 如果哪天想限制来源：`ALLOWED_ORIGIN` 填 `https://你的域名`（PWA 装在手机上时来源可能是 `null`，那种情况就先留 `*`）。
