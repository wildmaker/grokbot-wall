# Grok Build Hackathon Wuhan｜武汉黑客松签到墙与局域网 BOSS 游戏

本项目用于 **Grok Build Hackathon Wuhan｜武汉黑客松（2027-01-09，星期六，北京时间）**，由 SpaceXSI Community 社区主办。同一个大屏页面提供两种模式：实时签到欢迎墙，以及最多 **100 人同屏**的局域网 BOSS 弹幕游戏。游戏只在本地局域网运行。

技术栈：Node.js、Socket.IO、Three.js、Canvas 2D。

## 目录

- [双模式说明](#双模式说明)
- [快速启动](#快速启动)
- [环境变量](#环境变量)
- [macOS 防火墙与局域网访问](#macos-防火墙与局域网访问)
- [首次部署（新机器 / 新 clone 先做）](#首次部署新机器--新-clone-先做)
- [现场速查（先看这里）](#现场速查先看这里)
- [配置：一个仓库，多场活动](#配置一个仓库多场活动)
- [发码（默认关闭）](#发码默认关闭)
- [轮询脚本说明](#轮询脚本说明)
- [控制台](#控制台)
- [局域网游戏](#局域网游戏)
- [部署签到台到服务器（可选）](#部署签到台到服务器可选)
- [键位与 URL 参数](#键位与-url-参数)
- [仓库结构](#仓库结构)
- [致谢](#致谢)

## 双模式说明

按 **G** 或点击大屏上的模式切换按钮，可在两种模式之间切换。

### 默认模式：签到欢迎墙（\`/\`）

- 背景上方有从右向左滚动的大标题：\`GROK BUILD HACKATHON WUHAN · 2027.01.09 · 武汉黑客松\`。标题从标志后方经过并循环显示，可用 \`?headline=…\` 临时覆盖。
- 画面左侧是大型 3D ASCII Grok Build 标志，随时间缓慢转动。
- Luma 签到后，标志会短暂脉冲，右侧和下方的实时编译信息区打印签到命令，字符解码成姓名，最后显示 \`BUILD SUCCEEDED\`。
- 兑换码邮件默认关闭。

### 游戏模式：百人 BOSS 弹幕（\`/?mode=game\`）

- 大号 3D ASCII Grok Build 标志作为 **BOSS**，尺寸与默认模式的标志一致。BOSS 发射扇形和螺旋弹幕，范围攻击前会变红预警，有时还会冲撞玩家。每位玩家有 3 条生命。
- 最多 100 名玩家可在同一局域网内同时参战。手机扫描大屏左下角二维码，即可横向握持，把手机当作 **Xbox 360 虚拟手柄**：左侧摇杆移动，**A** 冲刺，按住 **B** 慢移，**X** 发气泡，**Y** 在淘汰后复活。
- 默认用 Luma 报名邮箱认领已签到角色，也可以输入昵称匿名加入，昵称留空则自动分配。
- 手柄右上角的 **「← 换名字」** 会让当前角色退出竞技场并返回加入界面。已填写的邮箱和昵称会保留，可修改后重新加入，签到记录不受影响。
- 支持 \`navigator.vibrate\` 的手机浏览器会提供本地震动：按键时轻震，受击、淘汰、复活和 BOSS 预警使用不同节奏。不支持震动的浏览器（如 iOS Safari）照常运行，受击时手柄界面会有轻微视觉震动。大屏在 BOSS 冲撞或范围攻击时会轻微晃动，系统开启「减少动态效果」时不晃动。

## 快速启动

需要 Node.js 22 或更高版本。只想在本机预览时，不需要配置 Luma：

\`\`\`sh
npm install
npm run build
node game-server.mjs
\`\`\`

| 用途 | 地址 |
| --- | --- |
| 默认模式大屏 | \`http://localhost:3100/\` |
| 游戏模式大屏 | \`http://localhost:3100/?mode=game\` |
| 手机手柄 | 扫描游戏模式大屏上的二维码，或打开 \`http://<主机局域网IP>:3100/play\` |
| 健康检查 | \`http://localhost:3100/health\` |

指定端口和手机可访问的局域网地址：

\`\`\`sh
GAME_PORT=4190 LAN_GAME_URL=http://192.168.0.198:4191 node game-server.mjs
\`\`\`

上例中的 4191 适用于通过其他程序把局域网流量转发到 4190 的情况。没有转发时，省略 \`LAN_GAME_URL\`，二维码会自动使用主机局域网 IP 和 \`GAME_PORT\`。

在运行游戏服的同一台电脑上，可以手动注入测试签到：

\`\`\`sh
curl -X POST http://127.0.0.1:4190/api/checkins/sync \\
  -H 'Content-Type: application/json' \\
  -d '{"checkins":[{"email":"test@example.invalid","name":"小武"}]}'
\`\`\`

- \`POST /api/checkins/sync\` 只接受本机回环请求，不需要鉴权头。每批最多 500 人、512 KiB，按邮箱去重；可选字段 \`checkedInAt\` 使用 ISO 8601 时间。
- 现场正式使用时，由签到台和 Luma 轮询脚本自动同步签到，见下文[局域网游戏](#局域网游戏)。
- 游戏服只在内存中保存游戏名单和战局，重启后会清空。游戏服重启后可向签到台发送 \`POST /resync\` 重新同步。
- \`GET /api/checkins/summary\` 查看同步统计，\`GET /api/game/config\` 核对当前二维码地址。

离线预览可运行 \`npm run build -- --no-codes\`，用浏览器直接打开 \`dist/index.html\`，按空格模拟签到。这种构建不读取兑换码文件，直接打开文件也不会启动 Luma 服务。

### 进程说明

- **游戏服**（\`game-server.mjs\`）：同时提供默认模式大屏、游戏模式大屏和手机手柄页，计算游戏状态。
- **签到台**（\`serve.mjs\`）：保存签到名单、分配兑换码、发邮件。
- **轮询脚本**（\`luma-checkin-poller.mjs\`）：在组织者电脑上打开一个已登录 Luma 的 Chrome，读取签到名单，推给服务。

## 环境变量

游戏相关变量可写在仓库根目录的 \`.env\` 中，命令行前缀的环境变量优先。游戏服和签到台、轮询脚本必须使用相同的 \`GAME_PORT\`。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| \`GAME_PORT\` | \`3100\` | 游戏服监听端口，也是签到台和轮询脚本向本机同步签到的目标端口 |
| \`LAN_GAME_URL\` | 自动检测 | 覆盖二维码使用的局域网地址，例如 \`http://192.168.0.198:4190\`。只填写源地址，二维码会自动附加 \`/play\` |
| \`GAME_WALL_TOKEN\` | 空 | 可选。设置后，大屏模拟玩家入场和重置波次需要授权，大屏地址末尾加 \`#wallToken=<值>\` |
| \`PORT\` | \`8787\` | 签到台 \`serve.mjs\` 的端口 |
| \`LUMA_EVENT_URL\` | 空 | 本场 Luma 活动链接，武汉场为 \`https://luma.com/spacexai-wuhan0109\` |
| \`WALL_TOKEN\` | 空 | 可选。签到台访问密钥 |

其余变量见 [\`.env.example\`](.env.example)。不要把 \`.env\`、签到数据或兑换码提交到仓库。

## macOS 防火墙与局域网访问

手机和主机必须连接可互访的同一局域网。部分访客 Wi-Fi 会隔离设备，也会导致手机打不开手柄页。

如果 macOS 防火墙开启，而当前 Node.js 未被允许接收传入连接，手机扫码后可能一直空白或连接超时。大屏在本机 \`localhost\` 上仍可能显示正常。升级或通过 nvm 切换 Node.js 版本后，新路径的可执行文件需要重新放行。

1. 运行 \`which node\` 查看当前 Node.js 路径。
2. 打开「系统设置 → 网络 → 防火墙 → 选项」，添加当前 Node.js 并允许传入连接。
3. 用手机浏览器直接打开大屏显示的局域网地址，或在另一台局域网设备上访问 \`http://<主机局域网IP>:<端口>/health\` 检查是否连通。
4. 如果使用局域网转发，转发程序也必须被防火墙允许，并把 \`LAN_GAME_URL\` 设为手机实际访问的转发地址。重新扫码前确认二维码已更新。

测试签到的同步请求始终发送到主机上的 \`127.0.0.1:<GAME_PORT>\`，不要经过局域网转发地址。

## 首次部署（新机器 / 新 clone 先做）

仓库里**没有**可直接上线的活动配置。`.env`、`data/state.json`、`data/check-in-cache.json`、`data/codes.json`、`data/luma-browser-profile/` 都在 `.gitignore` 里，每人/每场本地生成。

**环境要求**

- Node.js 22+（Docker 镜像用 22；本机 22/24 均可）
- 本机已安装 **Google Chrome**（或 Chromium / Edge；找不到时可设 `LUMA_CHROME_PATH`）
- 有该场 Luma 活动的**组织者账号**（轮询要靠已登录会话读签到名单）
- 可选：Docker（只把服务放到服务器时才需要）

**只需做一次**

```sh
git clone -b feat/grok-build-live-compiler https://github.com/wildmaker/grokbot-wall.git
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
- 这是 Luma 未公开的接口，Luma 改版可能失效。也支持 `LUMA_API_KEY`（见 `.env.example`），本仓库默认按无 key、靠本机登录会话来用。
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

## 局域网游戏

签到台、Luma 轮询和游戏服在同一台电脑运行。大屏和手机连接同一个游戏进程。游戏服只收已签到者的邮箱、展示名和签到时间，游戏页与手柄页均不含兑换码。

### 启动与加入

```sh
npm run build
npm run game-server   # 终端 1
npm run serve         # 终端 2
npm run checkins:on   # 终端 3，首次使用先运行 npm run checkins:login
```

- 直接打开 `http://localhost:3100/?mode=game` 查看竞技场。也可打开签到台 `http://localhost:8787/`，按 D 开启轮询，按 G 往返签到墙和游戏。已设置访问密钥时，签到台地址加 `?key=<WALL_TOKEN>`。如需限制模拟签到与重置波次，设置 `GAME_WALL_TOKEN`，大屏地址末尾加 `#wallToken=<GAME_WALL_TOKEN>`。
- 手机和主机需在可互访的同一局域网，防火墙需放行游戏端口。默认二维码指向本机局域网 IP 和游戏服监听端口下的 `/play`。有多张网卡或使用端口转发时，可指定 `LAN_GAME_URL`。例如游戏进程监听 `GAME_PORT=4190`，局域网转发端口为 4191 时，填写 `LAN_GAME_URL=http://192.168.0.198:4191`。该地址必须通往同一游戏进程。
- 新签到会自动生成角色。扫码用报名邮箱认领，或输入昵称匿名加入。无邮箱的手动签到请走匿名入口。A 冲刺、按住 B 慢移、X 发气泡、Y 淘汰后复活。点「换名字」退出角色，可换昵称、改邮箱或再次认领原角色。

### 同步与检查

- 签到台和轮询进程只向 `127.0.0.1:<GAME_PORT>` 同步。默认游戏端口为 3100。每批超时 3 秒，失败后再试两次，签到照常进行。游戏服按邮箱去重，`GET /health` 可查看模拟耗时和玩家数，`GET /api/game/config` 可核对二维码入口，`GET /api/checkins/summary` 可查看脱敏统计。
- 首次轮询只建基线。游戏服重启后内存中的名单会清空，可向签到台发送下方请求来检查同步状态、重发已有签到并让运行中的轮询脚本从 Luma 补齐。切换活动时需重启游戏服。

```sh
# 已设置 WALL_TOKEN 时，先将它导出到当前终端环境
curl -H "x-wall-key: $WALL_TOKEN" http://127.0.0.1:8787/api/game-sync-status
curl -X POST -H "x-wall-key: $WALL_TOKEN" http://127.0.0.1:8787/resync
```

### 彩排百人并发

在独立测试战局的主机上运行 `npm run loadtest`，默认连接 `http://127.0.0.1:<GAME_PORT>`。要验证局域网转发，可在同一台主机运行 `GAME_PORT=4190 npm run loadtest -- http://192.168.0.198:4191`。签到注入仍走回环 4190，手柄连接走指定地址。脚本写入 50 条测试签到并连接 100 位玩家，持续 6 秒。报告包含加入数、掉线数、快照数、个人状态包数及模拟耗时。测试后重启游戏服以清除测试名单，勿在正式战局运行。

无法监听端口时，Node.js 22.6+ 可运行 `npm run loadtest -- --in-memory`。这会启动独立的临时战局，100 个 Socket.IO 客户端通过内存流完成 HTTP 握手、WebSocket 升级和收发。结果只反映同进程内的协议与模拟性能，现场网络延迟需另行测试。

用 `npm test` 运行规则、接入和同步测试。详细事件和快照格式见 [游戏接口](docs/game-protocol.md)。

## 部署签到台到服务器（可选）

此部分仅适用于签到台，游戏仍只支持本地局域网。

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
src/arena.js             游戏模式大屏渲染与界面
server/game-engine.mjs   服务端游戏规则、碰撞与 BOSS 时间线
server/checkin-store.mjs 游戏服签到名单与玩家身份认领
docs/game-protocol.md    游戏同步与实时通信接口
test/                    自动化测试
game-sync.mjs            签到台与轮询脚本共用的异步推送
scripts/loadtest-100.mjs 百人压测
assets/brand/            Grok Build SVG，构建内联白色图形标和字标，运行时挤出图形标路径
serve.mjs                服务：静态页、名单、发码、邮件队列、webhook
luma-checkin-poller.mjs  组织者电脑上的 Luma 轮询脚本
luma-event.mjs           把 Luma 链接/slug 解析成活动 id 和标题
build.mjs                构建 → dist/index.html、dist/game.html、dist/play.html（只有 index 可嵌码）
tunnel.mjs, hook-relay.mjs  笔记本模式：cloudflared 临时隧道 + 仅暴露 webhook
data/                    codes.json、state.json、check-in-cache.json、archive/
```

## 致谢

three.js（MIT）和 qrcode-generator（MIT）放在 `src/vendor/`。
