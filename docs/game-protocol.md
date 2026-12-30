# Grok Build 游戏接口

本地签到台与 Luma 轮询进程向游戏服单向同步。手机、大屏直接连接同一台游戏服的 Socket.IO 默认命名空间。大屏读取本地的 `GET /api/game-server` 获取 `gameServerUrl`，URL 参数 `gameServer` 优先，未配置时用同源。手机入口是推荐基址下的 `/play`。游戏服默认端口为 3100。

## 身份与输入

| 方向 | 事件 | 数据或行为 |
| --- | --- | --- |
| 大屏 → 服务端 | `wall:join` | 每次连接时订阅竞技场 |
| 手柄或键盘 → 服务端 | `player:join` | 传 `{email}` 认领，`{name}` 或 `{}` 匿名，重连时用 `{resumeToken}` |
| 服务端 → 发起者 | 上述加入事件的回调 | 成功返回 `{ok:true,id,name,resumeToken}`，失败返回 `{ok:false,code,error}` |
| 玩家 → 服务端 | `input` | `{x,y,focus}`，摇杆各轴 -1 到 1，右下为正，松手归零 |
| 玩家 → 服务端 | `action` | 字符串 `dash`、`emote` 或 `respawn`。冲刺冷却 1.5 秒 |
| 玩家 → 服务端 | `latency` | 无参数，测量回调往返时间 |
| 服务端 → 玩家 | `self` | 10 Hz，`{id,name,lives,dashCd,invuln}`，剩余时间单位为秒 |
| 大屏 → 服务端 | `wall:simulate`、`wall:reset` | 模拟入场、重置波次 |
| 服务端 → 大屏 | `arrival` | `{id,name}`，新角色入场 |

`id` 为数字。邮箱仅用于同步与认领。显示名、公开统计、快照和入场事件不得包含完整邮箱或重连令牌。同步请求使用服务端环境中的 GAME_SYNC_TOKEN，浏览器不接触此密钥。

大屏连接可通过 Socket.IO 的 `auth.wallToken` 提交单独的 GAME_WALL_TOKEN。配置后，模拟与重置需要该令牌。两个事件均接受可选回调，返回 `{ok:true}` 或 `{ok:false,code,error}`。

## 大屏快照

服务端以 30 Hz 模拟，每秒发送 20 次 `snapshot`。坐标按 16∶9 场地归一化到 0 到 1，原点在左上角，半径按场高归一化。

- `wave` 为波次，`online` 为当前在线人数。
- `players` 每项为 `[id,x,y,name,lives,invuln,dashing,emote,online]`，`invuln` 单位为秒。
- `bullets` 每项为 `[x,y,r,kind]`。
- `boss` 包含 `x,y,state,isRedAlert,ringRadius,fromX,fromY,toX,toY,progress`。当前段进度从 0 到 1。冲撞路径使用起点和终点坐标。

阶段依次为 `fan` → `spiral` → `aoe_charge`（1.3 秒）→ `aoe_fire` → `ram_telegraph`（1.1 秒）→ `ram_dash` → `ram_return`。两个 AOE 状态均启用红警。碰撞、扣命、无敌和重生由服务端裁定。
