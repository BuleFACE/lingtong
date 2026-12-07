# 2026-12-06 日常客户端换版记录与结论

**范围**：把用户日常在用的便携客户端 `令通-便携版` 从基线壳换成 P0/P1/P2 桌面能力版本。
**一句话结论**：替换本身成功、可回滚，但**新版启动后无法恢复登录态**（原因已定位，见第四节），已按预案回滚到旧版，用户客户端当前可用、登录态在。是否带代价升级需用户决定。

---

## 一、执行时间线（均 2026-12-06，UTC+8）

| 时间 | 动作 | 结果 |
| --- | --- | --- |
| 06:08 | 用冻结后源码重打便携包 `令通-便携版-桌面能力` | 367.9 MB / 113 文件；`store.js` 含显式数据目录覆盖、`seshat-service.js` 含加密 |
| 06:08 | 打包态验证 `--user-data-dir` 覆盖 | 通过：日志与数据都落在指定目录，包内 `data\` 仅剩 `.keep` |
| 06:09:33 | 备份并替换（`scripts\deploy\swap-daily-client.ps1`） | 备份 `backups\20261206-0609-换版前-令通`（441.6 MB / 433 文件）；进程优雅退出失败转 `taskkill /F` |
| 06:09:44 | 新版启动 | 页面停在 `#/welcome`，`logged=false`；日志显示 platform / seshat / deeplink / autostart / tray 全部装配成功 |
| 06:10 | **发现 data 被覆盖**：替换命令的 `/MIR /XD data` 未生效，目标 `data\` 被源包的 `data\.keep` 覆盖 | 立即从备份恢复 `data\`（83.6 MB） |
| 06:11 | 恢复后仍 `#/welcome`，页面显示「无法恢复登录信息」 | 判定为登录态问题，非文件损坏 |
| 06:12 | 用备份目录整体跑旧版（exe + app + data 全是换版前原件），`--shot` 截图 | **旧版登录正常**（`@admin`，主页、空间「1」可见）→ 证明原始数据是好的，问题由新版引入 |
| 06:13–06:20 | 隔离副本复现 + 二分：新版 + `LINGTONG_DESKTOP_PLATFORM=0` | 关平台开关后**登录正常**；开平台则报错 → 定位到桌面平台桥接 |
| 06:20 | 抓页面 console | `Unable to load session Error: Error decrypting secret access_token: no pickle key found.` |
| 06:21 | **回滚**：把 `backups\...\app` 与 `LingTong.exe` 拷回，data 不动 | 旧版启动，`--shot` 截图确认登录态在（`@admin`，主页） |
| 06:22 | 启动日常客户端（旧版） | 5 个进程正常；`data\` 为备份恢复后的原件 |

证据文件（本机）：
- `backups\20261206-0609-换版前-令通\`：整包备份（exe + app + data）
- `backups\swap.log`：替换/回滚逐行日志
- `_tmp\oldapp-shot.png`：旧版 + 原始数据的登录态截图
- `_tmp\rollback-shot.png`：回滚后旧版的登录态截图
- `_tmp\bisect*\shell-events.log`：新版失败现场主进程日志
- `_tmp\el\init.js`：Element 前端 bundle（分析 `getPickleKey` 契约）

---

## 二、替换脚本的一个真实缺陷（已修）

`scripts\deploy\swap-daily-client.ps1` 第一版用
`robocopy <源> <目标> /MIR /XD <目标>\data`
期望排除 data，实测**未排除**，导致目标 `data\` 被源包的空 `data\.keep` 镜像覆盖。

修复方向（下一版脚本必须改）：不要对整目录 `/MIR`，改为
1. 先把 `data` 改名为 `data.swap-bak`；
2. `/MIR` 同步整包；
3. 删除源包带来的空 `data`，把 `data.swap-bak` 改回 `data`；
4. 任一步失败即用备份回滚。

本次侥幸有备份，且备份是在进程退出后拍的，数据完整可恢复。

---

## 三、新版能力本身是通的（与登录态问题无关）

- 打包态：`window.electron` 注入、`initialise` 返回 `protocol=lingtong`、`supportsBadgeOverlay=true`、seshat native 从包内相对路径加载、`supportsEventIndexing=true`。
- 全新 profile 下的页面级 E2E（子智能体实测）：真实登录 → 建加密房 → 发 10 条 → 本地索引搜索命中 10 条 → 磁盘 `events.db` 为密文（`node:sqlite` 读作 `file is not a database`）→ 跨进程重启后仍命中。证据见 `evidence/desktop/p0-index-encryption/`。
- 也就是说：**新装一台机器、用新账号登录，一切正常；只有"带着旧数据升级"这一条路被登录态卡住。**

---

## 四、根因（已定位到具体报错，未彻底解决）

页面 console 的原始报错：

```
Unable to load session
Error: Error decrypting secret access_token: no pickle key found.
    at mm ... at MN.initSession (element-web-app.js)
```

含义与推论：

1. 现有 `data\` 里的 `access_token` **是以 pickle key 加密存储的**（localStorage 里只有 `mx_has_access_token=true` / `mx_has_pickle_key=true` 两个标记，没有明文 token；加密后的 secret 在 IndexedDB 里）。
2. 这个 pickle key **不在数据目录内**：换版前目录里没有 `data\secure\`，Windows 凭据管理器里也没有 Element/令通相关条目（`cmdkey /list` 无命中）。
3. 旧版壳没有 `window.electron`，Element 走纯 Web 平台分支，不触发 pickle 解密，因此旧版能正常登录。
4. 新版壳注入了 `window.electron`，Element 走 `ElectronPlatform.initSession` → 调用 `getPickleKey` → 我们返回 `null`（`secure/` 下无密钥文件）→ 解密失败 → 弹「无法恢复登录信息」。

补充事实：Element 前端里存在两套 pickle 契约（`ipcCall("pickleKey", [user, device])` 走 WebCrypto 在渲染层加解密、以及 `ipc.call("getPickleKey", user, device)` 走主进程）。本次报错发生在 `initSession`，说明命中的是需要主进程提供密钥的那条路径。

**结论**：这不是"新版坏了"，而是**旧数据的凭据加密密钥从来没落在我们能读到的地方**。任何带 pickle 能力的新版本，在这份数据上都会遇到同一堵墙。

---

## 五、可选处理路径（需用户决定）

| 方案 | 做法 | 代价 | 风险 |
| --- | --- | --- | --- |
| A. 维持现状（当前状态） | 旧版继续当日常客户端；新版只在 `令通-便携版-桌面能力` 目录里做试用 | 桌面能力（加密搜索/深链/自启/角标/屏幕共享）日常用不上 | 无 |
| B. 升级 + 重登一次 | 换新版，首次启动点「移除此设备」→ 用 admin 账号重新登录 | 需要一次登录；该设备的本地加密历史（megolm 会话）可能读不回来 | 旧设备加密历史丢失，除非服务端有 key backup |
| C. 双开并存 | 旧版留作日常，新版装到独立目录、用独立 `data\`（`--user-data-dir` 已可用），两边各自登录 | 两个设备、两份索引；同一账号会多一条设备记录 | 低，但需要用户接受"两个客户端" |
| D. 找回原 pickle key | 若这份数据是从 Element Desktop 迁移来的，可从原 Element 安装的 Windows 凭据管理器条目导出密钥，让新壳兼容读取 | 需要原 Element 安装仍在、凭据未清 | 只在"确有原 Element"时可行，当前 `cmdkey /list` 无命中，基本排除 |

我的建议：**A 或 C**。理由：桌面能力对日常使用是锦上添花，而 B 的代价（可能丢加密历史）对一个正在内网做演示的环境来说不划算；真正要上新能力时，C 能让你在不牺牲现有登录态的前提下先跑起来。

---

## 六、若后续要做 B/C，技术前置

1. `swap-daily-client.ps1` 按第二节改成"改名-同步-改回"。
2. 新壳 `getPickleKey` 契约与 Element 实际调用名对齐（当前两套并存，需按实际命中的那条实现，并在日志里打印被调用的方法名与 user/device，便于现场排查）。
3. 升级向导：首次启动检测到「有 `mx_has_pickle_key=true` 但无 `secure/pickle-*.bin`」时，主动提示"需要重新登录"，而不是让 Element 弹一段看不懂的英文错误。

---

## 七、决策（2026-12-06，用户已定）

**选定方案 A：维持现状。**

- 日常客户端继续用**旧版** `令通-便携版`，不升级、不重新登录；登录态与既有数据保持原样。
- 新版继续保留在 `令通-便携版-桌面能力` 目录，作为独立试用版，不接管日常数据、不改注册表默认打开方式以外的任何系统状态。
- 不执行 B（重登升级）、不执行 C（双开接入日常），也不做数据迁移。

**决策时的现场核对（2026-12-06 06:3x，执行人：主控，只读核对，未操作客户端）**

| 核对项 | 结果 |
| --- | --- |
| 运行中的进程 | 5 个 `LingTong.exe`，可执行文件路径全部为 `…\令通-便携版\LingTong.exe`，启动时间 06:22:50–06:22:51 |
| 装的是哪版 | `resources\app\src` 共 16 个文件、无 `src\main\desktop` 目录、`tray.js` 1823 字节、`store.js` 无 `LINGTONG_DATA_DIR` 覆盖 → **确认为旧版（换版前基线）** |
| 数据目录 | `data\` 374 文件 / 114.6 MB；**无 `secure\`、无 `seshat\`**（这两个只有新版才会建）→ 新版能力未写入过日常数据 |
| 数据增长来源 | 增长来自客户端自身运行缓存（WebStorage、IndexedDB、`shell-events.log`、`window-state.json`），属正常使用写入，非本次换版改动 |
| 备份可用性 | `backups\20261206-0609-换版前-令通` 完整保留（exe + app + data），可随时整体回滚或用于方案 B/C 的一次性实验 |

**本次不再推进、等用户另行确认的事项**

1. ARM64 真机验收（k3s 安装、`ctr import`、渲染函数实跑、探针、PG locale、retag）。
2. TURN 双端真实通话验证（同房间两端媒体协商、音频回环、TCP relay、5349 TLS）。
3. 红队复验登记的 4 条非阻断观察项（渲染函数反斜杠转义、manifests README 措辞滞后、systemd 变量展开口径、巡检磁盘百分比未剥 `%`）。

**下次若要切换（方案 B/C）的最小操作**

- 先 `git`-无关地整包备份 `令通-便携版`（脚本 `scripts\deploy\swap-daily-client.ps1` 已内置备份）；
- 方案 C：把 `令通-便携版-桌面能力` 复制到新目录，加 `--user-data-dir=<新数据目录>` 或 `LINGTONG_DATA_DIR` 启动，两边数据互不影响；
- 方案 B：确认可接受"新设备 + 旧本地加密历史可能读不回"后，再执行替换并在首启时完成一次登录。


### 7.7 r2 打包期只读核对（2026-12-06 15:20，未触碰客户端）

出 r2 离线包期间做了一次纯只读核对，确认 1A 仍在生效：

| 核对项 | 实测值 | 判定 |
| --- | --- | --- |
| 运行进程 | `令通-便携版\LingTong.exe` 5 个，PID 31244/14664/10520/23136/33016，创建时间仍为 06:22:50–06:22:51 | 未重启、未换版 |
| 程序版本特征 | `resources\app\src` 16 文件、无 `src\main\desktop`、`tray.js` 1823 B、`store.js` 无 `LINGTONG_DATA_DIR` | 仍是旧版 |
| 数据目录 | `data\` 375 文件 / 115.3 MB；无 `secure\`、无 `seshat\` | 未被新版写入 |
| 最新写入 | `data\WebStorage\QuotaManager(-journal)` 15:18:50、`data\Code Cache\wasm\*` 15:16 | 客户端自身运行写入，非换版动作 |

同期完成的口径收紧（只影响新版构建，不影响运行中的旧版）：

- `MEDIA_ENABLED` 默认改为关闭，`call-ui` 仅 `LINGTONG_MEDIA=1` 时注入 → `令通-便携版-桌面能力` 与 r2 安装包/绿色包均按「本期不交付通话」重建；
- 包内 A/B 路径不变：日常用 `令通-便携版`，试用/候选用 `令通-便携版-桌面能力`，回滚仍走 `backups\20261206-0609-换版前-令通`。
