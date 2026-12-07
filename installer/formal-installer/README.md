# 正式版 Windows 安装器（Inno Setup 6）

## 目录

```text
installer/formal-installer/
├─ build/installer-formal.iss    # Inno 脚本
├─ branding/wizard.bmp           # 侧边图 164×314
├─ branding/wizard-small.bmp     # 右上小图 55×55
├─ redist/                       # 放 vc_redist.x64.exe（不入 Git）
├─ app-build/stage/              # 放便携版内容（不入 Git）
└─ installer/                    # 输出目录（不入 Git）
```

## 安装器做了什么

- 按用户安装到 `%LOCALAPPDATA%\LingTong`，`PrivilegesRequired=lowest`，不需要管理员；
- 中文向导，隐藏语言选择；
- 可选桌面快捷方式、开机自启；
- 检测 VC++ 2015–2022 x64，未安装则静默装 `vc_redist.x64.exe`；
- 勾选开机自启时，只写 `data\shell-meta.json` 种子，不直接写 Run 项，避免和壳内托盘开关打架；
- 卸载时清理深链协议、Run 项；交互式卸载询问是否删除 `data`，静默卸载默认保留。

## 构建

### 1. 准备 stage

把便携版内容复制到 `app-build/stage`：

```text
app-build/stage/
├─ LingTong.exe
├─ resources/app/...
├─ locales/...
└─ data/.keep
```

删除 `data` 里的登录态、缓存、日志；只留空目录。

### 2. 改地址

安装器本身不写地址，地址在 stage 里：

```text
app-build/stage/resources/app/src/main/config.js
app-build/stage/resources/app/assets/element-config.json
```

改 `ELEMENT_URL`、`HOMESERVER_URL`、`base_url`、`server_name`、`permalink_prefix`。`server_name` 是 Matrix 身份，已有账号时不要改。

### 3. 准备依赖

- `redist/vc_redist.x64.exe`：VC++ 2015–2022 x64，SHA256 见 `redist/README.md`；
- Inno Setup 6：安装后使用 `ISCC.exe`；
- 中文语言包：`Languages\ChineseSimplified.isl`。

### 4. 编译

```powershell
& "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" `
  .\build\installer-formal.iss
```

输出：

```text
installer/LingTong-0.1.0-x64-setup-192.168.11.37.exe
```

`OutputBaseFilename` 里的 `192.168.11.37` 是硬编码的，换服务端地址时同步改这一行，避免文件名和实际配置不一致。

> ISS 顶部注释提到 `pwsh build\build-all.ps1`，当前交付目录里没有这个脚本；以上面的 `ISCC` 命令为准。

## 离线构建套件（重要）

在完全断公网的内网重打安装器，需要单独准备一个构建套件，至少包含：

```text
build-kit/
├─ tools/inno-setup/ISCC.exe
├─ tools/inno-setup/Languages/ChineseSimplified.isl
├─ app-build/stage/            # 已打好的便携版内容
├─ branding/wizard.bmp
├─ branding/wizard-small.bmp
├─ redist/vc_redist.x64.exe
└─ build/installer-formal.iss
```

当前 r2 离线总包**不包含** ISCC、ISS、安装器品牌图和 `stage`，所以不能直接在内网重打安装器。需要把本目录和构建套件一起带入内网。仓库只保留源码，不保留这些大文件。

## 静默安装

```powershell
.\LingTong-0.1.0-x64-setup-192.168.11.37.exe /VERYSILENT /SUPPRESSMSGBOXES `
  /NORESTART /TASKS="desktopicon,startup" `
  /DIR="$env:LOCALAPPDATA\LingTong" /LOG="$env:TEMP\lingtong-install.log"
```

## 签名

当前未签名，首次运行可能触发 SmartScreen。内网可加白名单；要签名时用 PFX/Token + `signtool`，SHA256 + 时间戳，并在 Inno 里配 `SignTool` / `SignedUninstaller`。签名顺序：先签 `LingTong.exe` 等内层文件，再签安装器。

## 检查

- 安装路径是 `%LOCALAPPDATA%\LingTong`；
- 桌面快捷方式、开始菜单项存在；
- 勾选自启后 `data\shell-meta.json` 有 `{"autoStart": true}`；
- 卸载后深链注册和 Run 项被清理；
- 交互式卸载选“否”时 `data` 保留。
