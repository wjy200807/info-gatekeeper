# 信息守门员 · Information Gatekeeper

贴一段文字，看看该不该信。

面向知乎黑客松 S3「AI × 知识与探索」赛道的内容可信度分析工具。

## 当前状态

**已接入真实大模型并部署到公网**，线上实测返回 `fallback: false`，即走的是实时分析。

本地未配置 Key 时，服务端返回预置的样例结果（同时也是线上版的失败兜底数据），
响应带 `fallback: true`，页面顶部明确标注「不是本次实时分析」，
因此页面在任何情况下都不会白屏，也不会把样例冒充成实时结果。

## 本地运行

需要 Node.js 20 及以上版本（自带 fetch，与线上镜像 `node:20-alpine` 一致）。无需安装任何依赖。

```bash
node server/index.js
```

然后在浏览器打开终端里打印的地址（默认 http://127.0.0.1:3000）。

## 部署到 CloudBase 云托管

项目已包含 `Dockerfile` 与 `.dockerignore`，可直接上传部署。
完整步骤见 [部署说明.md](./部署说明.md)。

关键参数：上传 `info-gatekeeper` 文件夹本身，端口填 **3000**，
Key 在控制台「环境变量」中配置为 `DEEPSEEK_API_KEY`。

## 目录结构

```
info-gatekeeper/
├── server/
│   ├── index.js           # 最小服务端：静态文件 + 各 /api 接口
│   ├── prompt.js          # 提示词与输出结构定义（产品的核心）
│   ├── samples.js         # 三个固定演示样本
│   ├── mock.js            # 未接 Key 时的预置结果 / 线上失败兜底
│   ├── zhihu-sources.js   # 知乎开放能力预存数据读取
│   ├── auth.js            # 知乎登录路由：发起 / 回调 / 退出 / 记录
│   ├── oauth.js           # 知乎 OAuth 客户端（含 mock 模式）
│   ├── session.js         # 签名 Cookie 会话，Token 只留服务端
│   └── records.js         # 「我的记录」内存存储
├── data/
│   └── zhihu-sources.json # 知乎搜索预存结果（运行时不再消耗接口额度）
├── public/
│   ├── index.html
│   ├── style.css
│   ├── app.js
│   └── kanshan/           # 刘看山动态素材（4 个 GIF）
├── Dockerfile             # 云托管部署镜像（node:20-alpine，端口 3000）
├── .dockerignore
├── package.json           # 无 dependencies，engines 限定 Node 20
├── 产品说明计划书.md
├── 部署说明.md             # CloudBase 云托管部署步骤
├── .env.example           # 环境变量模板（真实 .env 不进仓库）
└── .gitignore
```

## 知乎开放能力

使用**知乎搜索**能力，针对三个固定演示示例的话题采集真实社区讨论，
预存为 `data/zhihu-sources.json`，在结果卡下方展示对照讨论。

### 只绑定固定示例

该模块**只在使用三个固定示例时出现**，用户自行输入的内容不展示。

原因：预存数据是针对特定话题采集的。若对任意输入都展示，会出现
「贴一段健身内容、底下冒出租房押金讨论」这类话题错配——对一个判断可信度的
产品，错配的关联内容比不展示更损害可信度。

实现上按 `sampleId` 绑定（见 `server/zhihu-sources.js` 的 `SAMPLE_TOPIC`），
而非按内容类型猜测；用户改动输入框后 `activeSampleId` 立即清空。

**限制**：这不是实时检索，是针对特定话题采集当日的结果快照。

数据采集方式：

```
zhihu-cli search zhihu --query "<话题>" --count 5
```

## 知乎账号登录（OAuth）

登录是**附加能力**：不登录时所有分析功能照常可用，登录后多一项「我的记录」。

### 接口

| 路由 | 方法 | 说明 |
|---|---|---|
| `/api/auth/login` | GET | 生成 state，跳转知乎授权页 |
| `/api/auth/callback` | GET | 接收 `authorization_code`，换 token，建会话 |
| `/api/auth/logout` | POST | 销毁会话 |
| `/api/auth/me` | GET | 当前登录态（不返回 token） |
| `/api/auth/config` | GET | 配置自检，只返回布尔值 |
| `/api/records` | GET/POST | 我的记录：读列表 / 写一条 |
| `/api/records/delete` | POST | 删除一条 |

### 凭证获取

项目广场 → **先【发布】项目** → 再【编辑项目】→「查看分配的三方应用的 App ID 和 Key」。
凭证在项目发布后才可见，不是付费项。

### 回调地址

必须与赛事页面登记值**逐字符一致**，包括协议、域名、端口、路径和尾部斜杠。
当前登记值写在 `.env.example` 里；本地调试与线上地址需分别登记。

### 演示登录（mock）

未配置 `ZHIHU_OAUTH_APP_ID` / `APP_KEY` / `REDIRECT_URI` 时自动启用：
跳过真实授权页，直接建立一个演示会话，用于验证登录态、记录读写与退出。
页面顶部会显示明确提示，不会伪装成真实登录。配齐凭证后自动关闭。

### 已知限制

- **会话存进程内存**：云托管重启或重新发布后，所有用户需重新登录。
- **「我的记录」同样是内存存储**：重启即清空，且只存 80 字摘要，不存原文全文。
  这与「服务端不保存原文」的承诺一致，但也意味着它不是可靠的长期存储。
- **`state` 校验不完整**：知乎授权回调实测不一定回传 `state`。当前策略是
  「回传了就必须对上，没回传则放过」，**不构成完整的登录 CSRF 防护**，
  上线前需平台确认是否支持 `state`。
- **无 token 刷新**：资料未定义 refresh token 协议，过期后需用户重新授权。
- 多实例横向扩容需改为 Redis 等共享会话存储，当前实现不支持。

## 安全约定

- 模型 Key 只存在于服务端环境变量，前端代码与本仓库都不包含 Key。
- 浏览器只请求本站的 `/api/analyze`，不直接请求任何第三方模型接口。
- 服务端固定提示词、模型与接口地址，前端无法修改。
- 不记录用户提交的正文。
- 对外只返回统一错误文案，不透传第三方错误详情。
- **OAuth access token 与 Access Secret 只留在服务端**，浏览器 Cookie 里
  只有「随机会话 ID + 昵称 + 头像 + HMAC 签名」。
- 会话 Cookie 用 `SESSION_SECRET` 做 HMAC-SHA256 签名，并带
  `HttpOnly` / `SameSite=Lax`；HTTPS 下自动加 `Secure`。
  **未设置 `SESSION_SECRET` 时随机生成，绝不回退到硬编码密钥。**
- 登录跳转的 `next` 参数只接受站内相对路径，防止 open redirect。
- `uid` 为 int64，在 JSON 解析阶段用正则无损取出并全程按字符串处理，不转 Number。

## 第三方引用清单

本项目未使用任何第三方运行时依赖或开源库（`package.json` 的 `dependencies` 为空）。

- **知乎官方 IP「刘看山」动态素材**：来自赛事官方素材包 `kanshan_material.zip`
  （`zhstatic.zhihu.com/skill/application/beb7-261112/kanshan_material.zip`）。
  使用文件：`待机_5秒`、`电脑_6秒`、`打招呼_4秒`、`瞌睡_5秒` 四个透明背景动态图，
  分别重命名为 `idle.gif`、`working.gif`、`greet.gif`、`sleep.gif`。
  已统一缩放至 180×180 并抽帧压缩（3.8 MB → 724 KB）。
  **按赛事规范，该形象仅可在比赛期间使用，赛后不得商用。**
- **字体**：使用系统默认中文字体栈，未内嵌任何外部字体文件。

## 声明

本项目为知乎黑客松 S3 参赛作品，非知乎官方产品。
分析结果由 AI 生成，仅供参考，不构成任何结论性判断。
