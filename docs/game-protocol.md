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
| 大屏 → 服务端 | `wall:join` | 每次连接时订阅竞技场 |
| 手柄或键盘 → 服务端 | `player:join` | 传 `{email}` 认领，`{name}` 或 `{}` 匿名，重连时用 `{resumeToken}` |
| 服务端 → 发起者 | 上述加入事件的回调 | 成功返回 `{ok:true,id,name,resumeToken}`，失败返回 `{ok:false,code,error}` |
| 玩家 → 服务端 | `player:leave` | 移除当前角色并使重连令牌失效，保留签到记录。断线时可在新连接补发 `{resumeToken}` 删除对应离线角色。可选回调返回 `{ok:true}` |
| 玩家 → 服务端 | `input` | `{x,y,focus}`，摇杆各轴 -1 到 1，右下为正，松手归零 |
| 玩家 → 服务端 | `action` | 字符串 `dash`、`emote` 或 `respawn`。冲刺冷却 1.5 秒 |
| 玩家 → 服务端 | `latency` | 无参数，测量回调往返时间 |
| 服务端 → 玩家 | `self` | 10 Hz，`{id,name,lives,dashCd,invuln,bossState}`，剩余时间单位为秒，`bossState` 与快照中 `boss.state` 一致 |
| 大屏 → 服务端 | `wall:simulate`、`wall:reset` | 模拟入场、重置波次 |
| 服务端 → 大屏 | `arrival` | `{id,name}`，新角色入场 |

`id` 为数字。邮箱仅用于同步与认领。显示名、公开统计、快照和入场事件不得包含完整邮箱或重连令牌。正常断线可使用令牌重连。主动离开后需重新加入。

大屏连接可通过 Socket.IO 的 `auth.wallToken` 提交单独的 GAME_WALL_TOKEN。配置后，模拟与重置需要该令牌。两个事件均接受可选回调，返回 `{ok:true}` 或 `{ok:false,code,error}`。

## 大屏快照

服务端以 30 Hz 模拟，每秒发送 20 次 `snapshot`。坐标按 16∶9 场地归一化到 0 到 1，原点在左上角，半径按场高归一化。

- `wave` 为波次，`online` 为当前在线人数。
- `players` 每项为 `[id,x,y,name,lives,invuln,dashing,emote,online]`，`invuln` 单位为秒。
- `bullets` 每项为 `[x,y,r,kind]`。
- `boss` 包含 `x,y,radius,state,isRedAlert,ringRadius,fromX,fromY,toX,toY,progress`。半径 `radius` 为场高的 0.34，当前段进度从 0 到 1。冲撞路径使用起点和终点坐标。

阶段依次为 `fan` → `spiral` → `aoe_charge`（1.3 秒）→ `aoe_fire` → `ram_telegraph`（1.1 秒）→ `ram_dash` → `ram_return`。两个 AOE 状态均启用红警。碰撞、扣命、无敌和重生由服务端裁定。
