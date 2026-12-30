# Grok Build 游戏接口

签到台、Luma 轮询和游戏服运行在同一台主机上。手机与大屏使用同一游戏服的 Socket.IO 默认命名空间。

- 大屏读取 `GET /api/game-server`。签到台返回 `{gamePort}`，使用当前主机与该端口连接游戏服。游戏服返回 `{}`，使用同源。默认端口为 3100。
- 游戏服 `GET /api/game/config` 返回 `lanUrl`、指向 `lanUrl + '/play'` 的 `qrDataUrl`、`lanIp`、`port`、`activePlayers` 和 `syncedCheckins`。扫码地址优先使用 `LAN_GAME_URL`，否则使用检测到的局域网 IP 与实际监听端口。
- 签到台与轮询进程通过本机回环调用 `POST /api/checkins/sync`，无需鉴权头。每批最多 500 人、512 KiB，按邮箱去重，支持可选的 ISO 8601 时间 `checkedInAt`。例如在测试主机执行以下命令。

```sh
curl -H 'Content-Type: application/json' \
  -d '{"checkins":[{"email":"test@example.invalid","name":"小武"}]}' \
  "http://127.0.0.1:${GAME_PORT:-3100}/api/checkins/sync"
```

## 身份与输入

| 方向 | 事件 | 数据或行为 |
| --- | --- | --- |
| 大屏 → 服务端 | `wall:join` | 每次连接时订阅竞技场，立即获取完整快照。先加入大屏才能在同一连接上本地试玩 |
| 手柄或键盘 → 服务端 | `player:join` | 传 `{email}` 认领，`{name}` 或 `{}` 匿名，重连时用 `{resumeToken}` |
| 服务端 → 发起者 | `player:join` 回调 | 成功返回 `{ok:true,id,name,resumeToken,round}`，失败返回 `{ok:false,code,error}` |
| 玩家 → 服务端 | `player:leave` | 移除当前角色并使重连令牌失效，保留签到记录。断线时可在新连接补发 `{resumeToken}` 删除对应离线角色。可选回调返回 `{ok:true}` |
| 玩家 → 服务端 | `input` | `{x,y,focus,round}`，摇杆各轴 -1 到 1，右下为正，松手归零。按住慢移时 `focus` 为 `true` |
| 玩家 → 服务端 | `action` | 两个参数 `type, round`。支持 `fire` 射击、`dash` 冲刺（冷却 1.5 秒）、`respawn` 淘汰后复活。仍兼容 `emote` |
| 玩家 → 服务端 | `latency` | 无参数，测量回调往返时间 |
| 服务端 → 玩家 | `self` | 10 Hz，`{id,name,lives,dashCd,invuln,bossState,round}`，剩余时间单位为秒，`bossState` 与快照中 `boss.state` 一致 |
| 大屏 → 服务端 | `wall:simulate`、`wall:reset` | 模拟入场、全局重置。均无数据参数，可传回调 |
| 服务端 → 大屏 | `arrival` | `{id,name}`，新角色入场 |

`id` 为数字。邮箱仅用于同步与认领。显示名、公开统计、快照和入场事件不得包含完整邮箱或重连令牌。正常断线可使用令牌重连。主动离开后需重新加入。

大屏从地址片段 `#wallToken=<值>` 读取令牌，通过 Socket.IO 的 `auth.wallToken` 提交。仅已订阅的大屏可以模拟入场或全局重置。配置 `GAME_WALL_TOKEN` 后还需令牌匹配，留空时所有大屏均可操作。先以玩家身份加入的手柄不能再通过 `wall:join` 取得大屏权限。两个操作的回调返回 `{ok:true}` 或 `{ok:false,code,error}`。无权限返回 `FORBIDDEN`，超过频率限制返回 `RATE_LIMIT`。

大屏按 **G** 切换模式，按 **F** 切换全屏。游戏模式按 **Space** 模拟入场，按 **R** 或点击 **全局重置（RESET）** 开新一轮。点击「本地试玩」或按移动键即可加入。

| 动作 | 手机手柄 | 大屏本地试玩 |
| --- | --- | --- |
| 移动 | 左摇杆 | WASD 或方向键 |
| 冲刺 | A | Shift |
| 按住慢移 | B | B |
| 点射或按住连发 | X | J |
| 淘汰后复活 | Y | Y |

## 大屏快照

服务端以 30 Hz 模拟，每秒发送 20 次 `snapshot`。坐标按 16∶9 场地归一化到 0 到 1，原点在左上角，半径按场高归一化。

- `round` 为局号，初始为 1，每次全局重置加 1。`wave` 为本局波次，`online` 为当前在线人数。
- `players` 每项为 `[id,x,y,name,lives,invuln,dashing,emote,online]`，`invuln` 单位为秒。
- `bullets` 为 BOSS 弹幕，每项为 `[x,y,r,kind]`，最多 260 枚。
- `playerBullets` 为玩家能量弹，每项为 `[x,y]`，独立上限 360 枚。
- `playerHits` 为最近 6 个物理帧内的命中，最多 128 条，每项为 `[seq,x,y]`。序号在同一进程中递增。同一命中可以出现在连续快照中，大屏按序号去重，只播放一次局部碎裂特效。
- `leaderboard` 最多 8 条，每项为 `{id,name,bestSurvivalMs,status}`。数组顺序即名次，昵称按纯文本显示。
- `boss` 包含 `x,y,radius,state,isRedAlert,ringRadius,fromX,fromY,toX,toY,progress,hp,maxHp,shell`。当前阶段进度 `progress` 从 0 到 1。冲撞路径使用起点和终点坐标。

| 模式 | 基准中心（宽、高占比） | 基准半径 | 1920×1080 下的半径 |
| --- | --- | --- | --- |
| 默认签到墙 `/` | (0.34, 0.46) | 屏高的 34%，不超过屏宽的 25% | 367.2 px |
| 游戏 `/?mode=game` | (0.50, 0.46) | `boss.radius = 0.34 × 0.75 = 0.255`，按 16∶9 场高计算 | 275.4 px |

游戏中的保护壳、碰撞边界、弹幕起点、红色 AOE 预警轮廓、冲撞预警和残影都以游戏半径为基准。血条跟随 BOSS，保持在屏内并避开顶部状态栏。默认模式始终显示完整标志。切回游戏时，重新订阅的快照会恢复本局损伤。

每波依次经历 `fan`（扇形弹幕）→ `spiral`（螺旋弹幕）→ `aoe_charge`（蓄力 1.3 秒）→ `aoe_fire`（范围攻击）→ `ram_telegraph`（锁定冲撞路径 1.1 秒）→ `ram_dash`（冲撞）→ `ram_return`（归位）。两个 AOE 状态均启用红警。玩家初始有 3 条命，每次受击失去 1 条命，随后无敌 1.2 秒。碰撞、扣命、无敌和重生由服务端裁定。

## 玩家射击

手机 X 和大屏本地试玩 J 按下时执行一次 `socket.emit('action', 'fire', round)`，按住约每 250 毫秒再发一次。每次请求只尝试生成一枚子弹，服务端不保存按住状态。摇杆和慢移独立发送，例如 `socket.emit('input', {x:1,y:0,focus:false,round})`。玩家淘汰、冷却未结束、玩家弹池已满或 BOSS 已击破时忽略射击请求。

每位玩家的射击冷却为 7 个物理帧（约 233 毫秒）。服务端按发射瞬间的 BOSS 中心确定方向，子弹以每秒 1.2 倍场高的速度直线飞行，按子弹和 BOSS 的相对运动做连续碰撞检测。命中、飞出场地或达到 1.5 秒寿命时回收。`GET /health` 的 `bullets` 和 `playerBullets` 分别返回当前 BOSS 弹幕和玩家弹数量。

## 保护壳与击破

- 每份快照携带完整的 `boss.shell` 数组。96 个扇区以标志中心为原点，从正右方开始沿顺时针编号 0–95。每项为整数，0 表示完好，255 表示完全击穿。大屏按模型局部坐标移除受损字符并露出暗核，缺口跟随模型移动和旋转。碎片飞散后消退。刷新或丢失命中事件不会丢失损伤。
- `boss.maxHp = 96 × 255 = 24480`，`boss.hp = maxHp - sum(shell)`。服务端根据最近 1 秒内射击的不同玩家数 N（最少按 1 计）计算单发伤害 `round(400 / (1 + N))`。命中扇区优先承受约 40%，两侧各向外两格依次分摊约 20% 和 10%。局部击穿后，余量向最近仍完好的扇区扩展。
- 大屏在 BOSS 上方显示剩余百分比和 `hp / maxHp`，受击闪白。血量归零时进入 `defeated`，结束攻击循环，清空弹幕并停止存活计时。短暂庆祝结束后仍保持击破状态，直到收到全局重置。

## 全局重置

主持人大屏发送 `socket.emit('wall:reset', callback)`。全部大屏共用 3 秒冷却。服务端在回复成功前完成以下操作。

1. 将当前存活时长计入历史最佳，保留榜单，递增 `round`。BOSS 回到初始中心，`wave` 恢复为 1，阶段回到 `fan`，血量回满，`shell` 全部归零。清空 `bullets`、`playerBullets` 和 `playerHits`。
2. 在场角色全部复活归位，恢复 3 条命并从零计时，清除移动、慢移、冲刺和射击冷却。保留在线玩家的 Socket.IO 连接、身份、`id` 和 `resumeToken`，无需重新加入。
3. 立即可靠发送完整的 `snapshot` 给所有大屏，向各在线玩家发送自己的 `self`。大屏收到新局号时清空旧碎片与插值状态，键盘和手机手柄取消持续输入。重置不影响签到墙和签到数据。

客户端从加入回执、`self` 或 `snapshot` 读取最新 `round`。服务端忽略局号不匹配的 `input` 和 `action`，防止上一局在途的连发或冲刺影响新局。旧客户端可省略局号，但无法利用该校验。

## 历史存活时间

服务端按 30 Hz 计时，`bestSurvivalMs` 取每个玩家历次和当前单轮存活时长的最大值，单位为毫秒。最后一条命耗尽或 BOSS 被击破时停表。首次认领场上角色、复活和全局重置都会重新计时，保留历史最佳。按最佳时长降序排列，同分时 `id` 较小的排在前面。`status` 表示当前状态，取值为 `alive`（存活）、`dead`（已淘汰）或 `left`（已离开）。

签到角色入场即开始计时。签到玩家按邮箱归一化后对应的数字 `id` 合并，重复认领沿用同一条记录。匿名新加入分配独立 `id`，即使重名也分别排名。`wall:simulate` 创建的演示角色不参榜。

断线后仍在场的角色继续巡逻，战斗期间存活的角色继续计时。匿名角色断线约 20 秒后移除。主动退出、超时移除或被挤出后，离场成绩与场上成绩一起排名。离场记录仅保留前 1,000 条，签到名单另存个人最佳以便再次认领。游戏服重启后清空。
