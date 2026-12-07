# 令通 桌面端打包（Windows 便携版）

产物：`element-shell\令通-便携版\`（约 358 MB）
主程序：`LingTong.exe`（产品名 令通 · 智能协同平台）

## 1. 一条命令出包

```powershell
cd <repo>\client\element-shell
pwsh -NoProfile -File scripts\package-portable.ps1 -Clean
```

脚本做四件事：拷 Electron 运行时 → 生成精简 `resources\app`（只带 `src`、`assets`、精简 `package.json`）→ 写 `portable.marker` 与 `data\`（数据不落 AppData）→ 用 rcedit 把图标和版本信息写进 exe。

## 2. 名字为什么是 LingTong.exe

窗口标题、任务栏、快捷方式显示的都是「令通」，只有可执行文件名保留 ASCII：
中文 exe 名在部分杀软、脚本调用、CI 里会踩编码坑，改显示名比改文件名划算。要中文名的话改脚本里 `$TargetExe` 一处即可。

## 3. 图标怎么来的

| 位置 | 文件 | 用途 |
| --- | --- | --- |
| exe 资源 | `assets\icon.ico`（来自 `令通品牌包\icons\favicon.ico`，16/32/48/256） | 文件管理器、任务栏、Alt-Tab |
| 窗口图标 | 主进程 `window.js` 的 `resolveIcon()` → `assets\icon.ico` | 窗口左上角 / 任务栏右键 |
| 应用内图标 | `assets\src-144/152/180.png`（由 1024 母版重采样） | 通知、PWA 类场景 |

rcedit 需要一次安装（不进 `package.json`，避免污染运行时依赖）：

```powershell
$env:npm_config_registry = "https://registry.npmmirror.com"
npm install --no-save rcedit
```

写入的字段：`ProductName=令通`、`FileDescription=令通 · 智能协同平台`、`CompanyName=DSH`、`FileVersion/ProductVersion=package.json 的 version`。
校验：`(Get-Item .\令通-便携版\LingTong.exe).VersionInfo`。

## 4. 目录结构

```
令通-便携版\
  LingTong.exe            带令通图标与版本信息
  *.dll *.pak *.bin locales\ ...    Electron 运行时
  resources\app\
    package.json          精简版（无 devDependencies）
    src\                  主进程 / preload / renderer
    assets\               图标
  portable.marker         主进程据此把 userData 指到 data\
  data\                   登录态、缓存、配置（整目录拷走即可迁移）
  使用说明.txt
```

## 4.5 原生资源（seshat）与 asarUnpack

便携脚本 `package-portable.ps1` 会把仓库 `resources\native\` 整目录复制到产物 `resources\app\resources\native\`（当前仅 `seshat\`：`index.js` 包装层、`index.node` 预编译二进制、`LICENSE`、`package.json`、`platform-package.json`）。`seshat-service.resolveNativeDir()` 优先按 `app.getAppPath()/resources/native/seshat` 定位；打包后该相对位置必须保持，否则 native 加载失败、索引自动降级。

脚本在复制后校验 `index.node` / `index.js` 存在：缺失只打警告、不中断打包（降级为纯 Web 搜索行为）。`assets\element-config.json` 随 `assets\` 目录进包，作为 `config.json` 拉取失败时的本地回落副本，需确认随包存在。

将来若改用 electron-builder 出 NSIS / MSI 安装包，注意：

1. **`asarUnpack` 必须包含 seshat 目录**：`.node` 二进制不能在 asar 归档内直接 require，需在 `electronBuilder.files` / `asarUnpack` 中解出，等价于：
   ```json
   "asarUnpack": ["resources/native/seshat/**"]
   ```
2. `LICENSE`（Apache-2.0）随包保留，合规上不删除。
3. 二进制为 **win32-x64 预编译**（matrix-seshat 6.0.1，N-API）；ARM64（鲲鹏 / 麒麟）无官方预编译包，需另行源码编译，不随 x64 包交付。
4. 干净机器上若 `.node` 加载报 DLL 缺失，先核查 VC++ Redist 2015–2022 (x64) 是否存在；官方包未旁置 `vcruntime140.dll`，必要时在离线包内附带运行时 DLL。

## 5. 换服务器地址

默认指向正式内网入口：`http://192.168.11.37:30180`（Element Web + Synapse 同端口，Ingress 分流）。
改地址不用重新打包，启动前设环境变量即可：

```powershell
$env:ELEMENT_SHELL_URL = "http://<新地址>:30180"
.\LingTong.exe
```

生产部署（鲲鹏 ARM64 + 麒麟 V10 + K3s）要出 Linux 版并上 HTTPS，见 `docs/SHELL-FRAME-V1.md` 第 6 节遗留项。

## 6. 已知限制

1. **便携版不是安装器**：`package-portable.ps1` 产出的是免安装目录；正式 exe 安装器在 `installer/formal-installer`，用 Inno Setup 6 编译，见该目录 `README.md`。electron-builder/NSIS 只是备选方案，当前不使用。
2. **未签名**：首次运行可能弹 SmartScreen「未知发布者」，内网可加证书或走白名单。
3. **体积 358 MB**：Electron 运行时占绝大部分，`locales\` 可裁到只留 `zh-CN`，能省约 40 MB。
4. 打包脚本依赖 PowerShell 5.1 读 UTF-8 BOM：脚本和 `package.json` 都以 **UTF-8 with BOM** 保存，改完记得保持，否则中文解析会炸。
