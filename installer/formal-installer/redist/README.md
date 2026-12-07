# VC++ 运行库（第三方，不入 Git）

把 Microsoft Visual C++ 2015–2022 Redistributable (x64) 放到本目录：

```text
redist/vc_redist.x64.exe
```

已知文件：

- 大小：25,635,768 B
- SHA256：`CC0FF0EB1DC3F5188AE6300FAEF32BF5BEEBA4BDD6E8E445A9184072096B713B`

安装器会在 `ssPostInstall` 检测注册表 `SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64` 和 `%SystemRoot%\System32\vcruntime140.dll`，已安装则跳过。

## 离线获取

从微软官方下载 `vc_redist.x64.exe`，在联网机构建一次，随离线包分发。不要从第三方站下载。

## 校验

```powershell
Get-FileHash .\vc_redist.x64.exe -Algorithm SHA256
```

哈希不一致就不要用。
