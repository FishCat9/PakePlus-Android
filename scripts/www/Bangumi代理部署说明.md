# Bangumi 中转部署（Cloudflare Worker，约 3 分钟）

## 为什么需要它
手机浏览器直接请求 `api.bgm.tv`，对方不返回跨域许可头，浏览器会直接拦掉，所以永远搜不出来。
让一个中转站替你去请求，再把许可头补上，就能用了。Bangumi 不需要 API Key，所以这里不用配任何密钥。

## 步骤
1. 打开 https://dash.cloudflare.com/sign-up ，用**邮箱 + 密码**注册（不要手机号、不要银行卡），去邮箱点验证链接。
2. 登录后左侧 **Workers & Pages** → **Create** → **Start with Hello World!** → **Deploy**。
3. 点 **Edit code**，把编辑器里的内容全删掉，粘贴本目录 `bgm-worker.js` 的全部内容 → 右上 **Deploy**。
4. 部署完会给你一个地址，形如 `https://cinebook-bgm.abc123.workers.dev`。
5. 在 App 里：设置 → 搜索数据源 → **Bangumi 代理地址** 填这个地址（结尾不要加斜杠）→ 点「保存」→ 再点「测试连接」。
   看到「成功：已连上 Bangumi」就好了，以后搜索全自动。

## 说明
- 只有 `/v0/...` 和 `/search/...` 两类路径会被转发，其它路径返回 404，不会被别人拿去当公共代理。
- 免费额度：每天 10 万次请求，个人用完全够。
- 想限制只有自己的 App 能用，在 Worker 的 Settings → Variables 里加 `ALLOWED_ORIGIN`，填你自己的域名。
- `*.workers.dev` 在国内部分地区可能打不开；如果测试连接失败而且提示"连不上"，可以给 Worker 绑一个自己的域名再试。
