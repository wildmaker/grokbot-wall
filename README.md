# Grok Build · 武汉黑客松签到欢迎墙

Luma 签到后，中央的 3D ASCII Grok Build 标志会短暂脉冲。下方打印签到命令，字符解码成姓名，最后显示 `BUILD SUCCEEDED`。兑换码邮件默认关闭。

离线预览可运行 `npm run build -- --no-codes`，用浏览器直接打开 `dist/index.html`，按空格模拟签到。这种构建不读取兑换码文件，直接打开文件也不会启动 Luma 服务。

- **欢迎墙**：一个网页，只负责显示，用任何普通浏览器打开即可。
- **服务**（`serve.mjs`）：保存签到名单、分配兑换码、发邮件。
- **轮询脚本**（`luma-checkin-poller.mjs`）：在组织者电脑上打开一个已登录 Luma 的 Chrome，读取签到名单，推给服务。

## 首次部署（新机器 / 新 clone 先做）

仓库里**没有**可直接上线的活动配置。`.env`、`data/state.json`、`data/check-in-cache.json`、`data/codes.json`、`data/luma-browser-profile/` 都在 `.gitignore` 里，每人/每场本地生成。

**环境要求**

- Node.js 22+（Docker 镜像用 22；本机 22/24 均可）
- 本机已安装 **Google Chrome**（或 Chromium / Edge；找不到时可设 `LUMA_CHROME_PATH`）
- 有该场 Luma 活动的**组织者账号**（轮询要靠已登录会话读签到名单）
- 可选：Docker（只把服务放到服务器时才需要）

**只需做一次**

```sh
git clone https://github.com/wildmaker/grokbot-wall.git
cd grokbot-wall
npm install

cp .env.example .env
# 必填：LUMA_EVENT_URL=https://luma.com/<本场活动>
# 建议：WALL_TOKEN=<随机字符串>（大屏用 /?key=<token> 打开）

# 不发兑换码也建议建空文件，避免误用示例假码：
printf '%s\n' '{"A": [], "B": []}' > data/codes.json
# 若要发码：按 data/codes.example.json 的格式写入真实码，并在 .env 填 RESEND_API_KEY、EMAIL_FROM

npm run checkins:login   # 弹出 Chrome → 登录 Luma 组织者账号 → 关掉该窗口即可
```

完成后进下面的「开门前」。换场次见「配置：一个仓库，多场活动」。

## 现场速查（先看这里）

### 开门前（至少提前 30 分钟）

```sh
# 若是全新机器，先完成上面的「首次部署」
npm start                # 终端 1：启动服务，窗口保持打开
npm run checkins:on      # 终端 2：启动轮询脚本，窗口保持打开
```

1. 大屏浏览器打开 `http://localhost:8787/`（设了 `WALL_TOKEN` 则加 `?key=<token>`），按 `F` 全屏。
2. 右下角点 **设置**（或按 `D`）打开控制台，打开 **轮询** 开关。底栏出现 `LUMA ● LIVE` 才算通。
3. 用测试账号在 Luma 签一次到，确认大屏有欢迎；然后在控制台顶部点 **重置**（清空名单，并从 Luma 重新读取一次最新的已签到名单，不触发欢迎动画；需要 `npm run checkins:on` 在运行），再正式开场。

### 签到期间：不要关这些

| 不要关 | 原因 |
| --- | --- |
| 终端 1（服务） | 关了大屏和名单都没了 |
| 终端 2（轮询脚本） | 关了没人去读 Luma，新签到不会上墙 |
| **轮询脚本弹出的那个 Chrome 窗口** | 它就是 Luma 的登录会话，可以最小化，但不能关。大屏不要用它打开 |
| 电脑休眠 / 断网 | 接电源，关闭自动休眠，尽量用有线网 |

### 状态灯（大屏底栏，控制台顶部同步显示）

| 显示 | 含义 | 处理 |
| --- | --- | --- |
| `POLL ○ OFF` / 轮询 ○ 关 | 轮询开关是关的 | 控制台打开 **轮询** |
| `LUMA ● LIVE 2s` | 2 秒前刚成功读过 Luma | 正常 |
| `POLLER ✗ OFFLINE` | 开关已开，但脚本没有心跳 | 终端 2 是否还在？Chrome 窗口是否被关？见下方"故障处理" |
| `POLLER ✗ NOT RUNNING` | 开关已开，但脚本从未启动过 | 运行 `npm run checkins:on` |
| `LUMA ✗ LOGIN` | Luma 登录过期 | 在脚本弹出的 Chrome 里重新登录；不行就 `npm run checkins:login` 后重启脚本 |
| `LUMA ✗ <错误>` | 上一次读取失败（网络、Luma 报错） | 脚本会自动重试；持续不好就看终端 2 的输出 |
| `WALL ✗ RECONNECTING` | 大屏页面连不上服务 | 检查终端 1 |

建议现场安排一个人专门盯这个灯。灯不是 `LIVE` 时，大屏不会报错，只是没人被欢迎。

### 故障处理

- **轮询脚本或 Chrome 被关**：脚本不会自动重开 Chrome。在终端 2 按 `Ctrl+C`，再运行 `npm run checkins:on`。已签到的人不会重复，断线期间新签到的人会补上。
- **服务被重启**：已签到名单保留（存在 `data/state.json`），但 **轮询开关会回到关闭**，要在控制台重新打开。想让它自动恢复，在 `.env` 设 `LUMA_POLL_ON_START=1`。
- **一时恢复不了**：控制台点 **+ 手动签到**（`M`）给到场的人录入，大屏照常欢迎。散场后点 **导出 CSV**（`Shift+E`）。
- **备份**：开场前和中途手动复制 `data/state.json`，防止写入时断电损坏。
- **没配活动就打开轮询**：会被拒绝并提示，在 `.env` 填 `LUMA_EVENT_URL`，或在 设置 里粘贴活动链接。

## 配置：一个仓库，多场活动

场次相关的内容都在本地的 `.env` 和 `data/`（不入库）。新一场就是换一份配置：

```sh
LUMA_EVENT_URL=https://luma.com/<your-event>   # luma.com 链接、slug 或 evt-… id
EVENT_NAME=                                    # 大屏标题；留空则用 Luma 上的活动标题
LUMA_POLL_ON_START=0                           # 默认 0：每次启动轮询都是关的
```

- 服务启动时通过 Luma 公开接口把链接解析成活动 id 和标题，**不需要登录**。
- 轮询脚本跟随服务当前的活动，两者不会读成不同的活动。设置里粘贴新链接可以切换活动。
- `.env` 优先于 `data/state.json` 里存的旧活动。
- **换场次**：
  1. 改 `.env` 里的 `LUMA_EVENT_URL`（可选改 `EVENT_NAME`）
  2. 把旧的 `data/state.json`、`data/check-in-cache.json` 移到 `data/archive/`（或删掉）
  3. 重启服务；若 Luma 登录仍有效可跳过 `checkins:login`，否则重跑一次
  4. 开门前再启动 `npm run checkins:on`（换活动后首次轮询只建基线，不会补发历史签到）
- 其他环境变量见 `.env.example`；常用的有 `WALL_TOKEN`（访问密钥）、`LUMA_CHECKIN_POLL_MS`（轮询间隔，默认 2000，最小 1000）。

## 发码（默认关闭）

- 控制台顶部有 **发码** 开关，默认关，只对之后签到的人生效。
- 要发码：把兑换码放进 `data/codes.json`（格式见 `data/codes.example.json`：`A`、`B` 两个池，每项 `{code, url}`），并在 `.env` 填 `RESEND_API_KEY` 和 `EMAIL_FROM`（发件域名需在 Resend 验证），再打开开关。
- **不发码**：用 `{"A": [], "B": []}` 的 `data/codes.json`。找不到这个文件时，服务会退回 `data/codes.example.json` 里的假码（终端会警告），欢迎墙仍可跑，但不要开「发码」。
- 彩排用：`EMAIL_DRY_RUN=1` 只写日志不发信；`EMAIL_TEST_TO=你的邮箱` 把所有邮件改发给你。正式开场前清掉。
- 邮件队列每秒发 2 封，失败会自动重试，重启后会重新排队未发的邮件。紧急接口：`GET /email/status`、`POST /email/sweep`、`POST /email/send-now`。

## 轮询脚本说明

- 依赖：`npm install` 装好的 `playwright-core` + 本机 Chrome（不是 Playwright 自带的 Chromium）。
- 脚本控制本机 Chrome（登录保存在 `data/luma-browser-profile/`，已被 Git 忽略），在 Luma 页面内调用组织者后台的签到名单接口，有新签到就 POST 到 `/allocate`。
- 欢迎墙页面不能直接请求 Luma：浏览器跨域会被拦，也带不上你的登录。所以必须由脚本代劳。
- 这是 Luma 未公开的接口，Luma 改版可能失效。也支持官方 `LUMA_API_KEY`（见 `.env.example`），本仓库默认按无 key、靠本机登录会话来用。
- 开关由服务控制：控制台关闭轮询时，脚本不会向 Luma 发请求。
- 常用命令：

```sh
npm run checkins:on       # 常驻运行，等待控制台的轮询开关
npm run checkins:once     # 读一次后退出
npm run checkins:status   # 只看本地缓存，不请求 Luma
npm run checkins:login    # 登录 Luma，保存会话
```

## 控制台

右下角 **设置** 按钮（或按 `D`）：搜索来宾、查看兑换码和二维码、重发邮件、收回兑换码、手动签到（`M`）、导出 CSV（`Shift+E`）、设置（活动链接、发码模式、轮询间隔），顶部的 **重置** 按钮清空名单并重新读取一次 Luma 已签到名单。

## 混合部署架构指南

现场电脑运行签到台和 Luma 轮询。游戏服只接收已签到者的邮箱、展示名和签到时间。大屏和手机通过 Socket.IO 连接同一个游戏进程。签到台的兑换码、Luma 会话、邮箱服务密钥和本地名单文件均留在现场。

### 1. 准备游戏服

本机试运行时，在已安装依赖的仓库执行以下命令。公开大屏必须使用 `--no-codes` 构建，游戏服会检查这个标记。两个进程共用仓库时，用 `npm run serve` 启动签到台，避免 `npm start` 重新生成含兑换码的页面。

```sh
npm run build -- --no-codes
npm run game-server
```

打开 `http://localhost:3100/?mode=game` 查看竞技场。用手机扫二维码或访问游戏服的 `/play`。默认端口为 3100。纯静态文件可用于预览默认签到动画，多人游戏需要运行中的游戏服。

公网部署时，在服务器上构建独立镜像。以下命令从部署环境传入两个独立随机密钥。先用密钥管理工具设置它们，勿把包含 Luma 密钥的本地 `.env` 整份交给容器。

```sh
: "${GAME_SYNC_TOKEN:?请先设置同步密钥}" "${GAME_WALL_TOKEN:?请先设置大屏控制密钥}"
docker build -f Dockerfile.game-server -t grok-build-game .
docker run -d --name grok-build-game --restart unless-stopped \
  -p 127.0.0.1:3100:3100 -e GAME_SYNC_TOKEN -e GAME_WALL_TOKEN \
  -e PUBLIC_GAME_URL=https://game.example.org grok-build-game
```

将示例域名替换成你的域名。HTTPS 反向代理将整个域名转发到 `http://127.0.0.1:3100`，为 `/socket.io/` 启用 WebSocket Upgrade。单场活动运行一个游戏进程。游戏状态和邮箱白名单保存在内存中，重启后需要补同步。公网务必配置 `GAME_SYNC_TOKEN`，未设置时同步接口只接受本机开发请求，反向代理可能使外部流量看起来来自本机。建议同时设置 `GAME_WALL_TOKEN` 限制模拟签到和重置波次。

### 2. 在现场电脑连接游戏服

保留本场的 `LUMA_EVENT_URL` 和 `WALL_TOKEN`，在本地 `.env` 增加以下配置。所有游戏地址只填协议、主机和可选端口，地址中不要放密码、路径或查询参数。

```dotenv
WALL_URL=http://127.0.0.1:8787
GAME_SERVER_URL=https://game.example.org
GAME_SYNC_TOKEN=<与游戏服相同的同步密钥>
```

```sh
npm run build -- --no-codes
npm run serve          # 终端 1
npm run checkins:on    # 终端 2，首次使用先运行 npm run checkins:login
```

1. 打开 `http://localhost:8787/?key=<WALL_TOKEN>#wallToken=<GAME_WALL_TOKEN>`，按 D 开启轮询。未启用对应保护时可省略该参数。切勿把同步密钥填到浏览器中。
2. 按 G 往返默认签到墙和游戏，或打开 `/?mode=game&key=<WALL_TOKEN>#wallToken=<GAME_WALL_TOKEN>` 直接进入。大屏自动读取本地 `/api/game-server`，可用 `&gameServer=https%3A%2F%2Fgame.example.org` 临时指定连接地址。该参数只影响这块大屏。
3. 新签到会自动投放像素小人。手机扫码后用报名邮箱认领，也可以匿名加入。无邮箱的手动签到只保留在本地，此时请走匿名入口。游戏中 A 冲刺、按住 B 慢移、X 发气泡、Y 淘汰后复活。

### 3. 局域网优先与现场检查

在现场电脑运行游戏服，可将 `GAME_SERVER_URL` 设为 `http://127.0.0.1:3100`（签到台和大屏均在该电脑），将 `LAN_GAME_URL` 设为手机可以访问的地址，如 `http://192.168.1.20:3100`。其他电脑上的大屏也应使用可达的局域网地址。确认手机和主机在同一网络、无线客户端可互访且防火墙允许 3100 端口。局域网 HTTP 适合可信网络彩排，正式收集邮箱建议使用 HTTPS。

二维码依次选择显式 `LAN_GAME_URL`、`PUBLIC_GAME_URL`、自动探测的局域网地址，指向对应的 `/play`。云端部署通常留空 `LAN_GAME_URL`。仅当局域网地址也能通往**同一进程**时才设置它。两台独立运行的游戏服不会共享战局。

- 游戏服 `GET /health` 查看模拟耗时和玩家数，`GET /api/game/config` 核对二维码入口，`GET /api/checkins/summary` 查看脱敏统计。
- 本地签到台 `GET /api/game-sync-status` 返回本进程的开关、待发人数和最近一次结果。轮询脚本也独立推送，结果见该终端的 `[game-sync]` 日志。游戏服按邮箱去重。每批超时 3 秒，失败后再试两次，本地签到照常进行。留空 `GAME_SERVER_URL` 可关闭同步。
- 首次轮询只建基线。游戏服重启、漏同步或需要补发已有名单时，可向本地签到台发送下方请求，重发已保存的签到记录并让正在运行的轮询脚本从 Luma 补齐。此操作保留本地记录。切换活动时也应更换或重启游戏进程，清除上一场的名单。

```sh
# 已设置 WALL_TOKEN 时，先将它导出到当前终端环境
curl -H "x-wall-key: $WALL_TOKEN" http://127.0.0.1:8787/api/game-sync-status
curl -X POST -H "x-wall-key: $WALL_TOKEN" http://127.0.0.1:8787/resync
```

### 4. 彩排百人并发

使用独立的本地游戏服运行 `npm run loadtest`。默认连接 `http://127.0.0.1:<GAME_PORT>`，也可用 `npm run loadtest -- https://game-test.example.org` 指向受信任的测试服，脚本会将本地配置的同步密钥发送到该地址。它会写入 50 条测试签到并连接 100 位玩家，持续 6 秒。报告包含加入数、掉线数、快照数、个人状态包数及模拟耗时。测试后重启该游戏服以清除测试名单，勿在正式战局运行。

无法监听端口时，Node.js 22.6+ 可运行 `npm run loadtest -- --in-memory`。这会启动独立的临时战局，100 个 Socket.IO 客户端通过内存流完成 HTTP 握手、WebSocket 升级和收发。结果只反映同进程内的协议与模拟性能，现场网络延迟需另行测试。

用 `npm test` 运行规则、接入和同步测试。详细事件和快照格式见 [游戏接口](docs/game-protocol.md)。

## 部署到服务器（可选）

只部署「服务 + 欢迎墙」。轮询脚本仍须在能弹出 Chrome、已登录 Luma 的电脑上跑，并把 `.env` 里的 `WALL_URL` 指到服务器。

```sh
cp .env.example .env                              # 至少填 LUMA_EVENT_URL、WALL_TOKEN
printf '%s\n' '{"A": [], "B": []}' > data/codes.json   # 发码则改成真实码
docker compose up -d --build                      # 服务监听 127.0.0.1:8787
# 或：./deploy.sh          # 要求 .env 里已有非空 WALL_TOKEN
# 或：./deploy.sh tunnel   # 同时起 Cloudflare named tunnel
```

- 公网域名可用 Cloudflare named tunnel：配置见 `docker-compose.yml` 里的注释，然后 `docker compose --profile tunnel up -d`。
- 服务是常驻 Node 进程，名单写在本地 `data/`，**不能直接放进 Vercel 或 Cloudflare Workers**。
- **同时准备本机和云端两套时**：同一时间只让一个当"主"（轮询脚本的 `WALL_URL` 指向谁，谁就是主）；两边用不同的 `WALL_TOKEN`；备用实例保持轮询关闭；如果发码，把 `codes.json` 拆成两份，避免两边发出同一个码。

`WALL_TOKEN` 保护除 webhook 和 `/assets` 外的所有路由。公开托管的页面不含兑换码。

## 键位与 URL 参数

| 键 | 作用 |
| --- | --- |
| `F` | 全屏 |
| `D` / `M` / `Shift+E` | 控制台 / 手动签到 / 导出 CSV |
| `G` | 切换默认签到墙和游戏 |
| `Space` | 默认演示模式模拟签到，游戏模式模拟玩家入场 |
| `WASD` / 方向键 | 游戏中加入本地试玩并移动 |
| `Shift` / `B` / `X` / `Y` | 游戏中冲刺 / 慢移 / 气泡 / 复活 |
| `R` | 游戏中重置波次 |

`?demo` 假数据 · `?demo&noauto&burst=5` 连续模拟五人签到后待机 · `?desk` 打开页面即展开控制台 · `?cell=22` 更大字号 · `?fine=2` 标志字符密度（1–4） · `?headline=…` 覆盖标题 · `?style=3&color=2&hold` 选择字符样式和颜色，待机时固定正面 · `?raw` 不带 ASCII 的 3D 场景。

没有配置活动的全新仓库会运行演示模式（假来宾、假码）。配置活动后，`/` 显示真实签到，`?demo` 可强制看演示。

## 仓库结构

```
src/index.html           欢迎墙页面（three.js 和 qrcode-generator 构建时内联）
src/play.html            横屏虚拟手柄
game-server.mjs          权威游戏服和游戏静态页
game-sync.mjs            签到台与轮询脚本共用的异步推送
scripts/loadtest-100.mjs 百人压测
assets/brand/            官方 SVG，构建内联白色图形标和字标，运行时挤出图形标路径
serve.mjs                服务：静态页、名单、发码、邮件队列、webhook
luma-checkin-poller.mjs  组织者电脑上的 Luma 轮询脚本
luma-event.mjs           把 Luma 链接/slug 解析成活动 id 和标题
build.mjs                构建 → dist/index.html 和 dist/play.html（--no-codes 生成不含码的公开版）
tunnel.mjs, hook-relay.mjs  笔记本模式：cloudflared 临时隧道 + 仅暴露 webhook
data/                    codes.json、state.json、check-in-cache.json、archive/
```

## 致谢

three.js（MIT）和 qrcode-generator（MIT）放在 `src/vendor/`。
