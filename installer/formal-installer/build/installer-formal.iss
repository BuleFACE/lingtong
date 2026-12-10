; 令通 Windows x64 离线安装包（Inno Setup 6）
; 与绿色包共用 app-build\stage 同一份 app 产物。
; 构建：pwsh build\build-all.ps1（本脚本由 ISCC 编译）

#define AppName "令通"
#define AppVersion "0.1.0"
#define AppPublisher "DSH"
#define AppExe "LingTong.exe"
#define RunValueName "com.lingtong.desktop"

[Setup]
AppId={{8F3C2A14-7B6D-4E21-9C5A-2D6E8F0B1A34}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={localappdata}\LingTong
DefaultGroupName={#AppName}
; 按用户安装：标准用户无需 UAC 即可装到 %LOCALAPPDATA%，卸载按用户隔离。
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64
ArchitecturesInstallIn64BitMode=x64
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
Compression=lzma2/ultra64
SolidCompression=yes
DisableProgramGroupPage=yes
WizardStyle=modern
WizardImageFile=..\branding\wizard.bmp
WizardSmallImageFile=..\branding\wizard-small.bmp
WizardImageStretch=yes
ShowLanguageDialog=no
OutputDir=..\installer
OutputBaseFilename=LingTong-Windows-x64
SetupIconFile=..\app-build\stage\resources\app\assets\icon.ico

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "快捷方式："
Name: "startup"; Description: "开机自动启动（最小化到托盘）"; GroupDescription: "附加选项："

[Files]
; 公共暂存产物（Electron 运行时 + resources\app）
Source: "..\app-build\stage\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs
; VC++ 运行库（按需静默安装；先检测已装则跳过）
Source: "..\redist\vc_redist.x64.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[UninstallDelete]
; 运行期在程序目录生成的调试日志（安装包本身不释放该文件），卸载时一并清掉。
Type: files; Name: "{app}\debug.log"
Type: files; Name: "{app}\server-url.txt"

[Code]
const
  RunValueName = '{#RunValueName}';

var
  KeepUserData: Boolean;
  ServerPage: TInputQueryWizardPage;

function ValidServerUrl(Value: String): Boolean;
var
  Authority, Host, Port: String;
  I, Separator, PortNumber: Integer;
begin
  Result := False;
  Value := Trim(Value);
  if Pos('https://', Value) = 1 then
    Authority := Copy(Value, 9, MaxInt)
  else if Pos('http://', Value) = 1 then
    Authority := Copy(Value, 8, MaxInt)
  else
    Exit;

  if (Length(Authority) > 0) and (Authority[Length(Authority)] = '/') then
    Delete(Authority, Length(Authority), 1);
  Separator := Pos(':', Authority);
  Host := Authority;
  if Separator > 0 then begin
    Host := Copy(Authority, 1, Separator - 1);
    Port := Copy(Authority, Separator + 1, MaxInt);
    for I := 1 to Length(Port) do
      if Pos(Port[I], '0123456789') = 0 then Exit;
    PortNumber := StrToIntDef(Port, 0);
    if (PortNumber < 1) or (PortNumber > 65535) then Exit;
  end;
  if (Length(Host) = 0) or (Length(Host) > 253) then Exit;
  for I := 1 to Length(Host) do
    if Pos(Host[I], 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-') = 0 then Exit;
  Result := True;
end;

procedure InitializeWizard;
begin
  ServerPage := CreateInputQueryPage(wpSelectDir, '连接令通服务器',
    '填写下载页显示的服务地址',
    '例如 http://192.168.1.20:30180，也可以填写管理员提供的 HTTPS 地址。');
  ServerPage.Add('服务地址：', False);
  ServerPage.Values[0] := ExpandConstant('{param:SERVERURL|' + GetPreviousData('ServerUrl', '') + '}');
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = ServerPage.ID) and not ValidServerUrl(ServerPage.Values[0]) then begin
    if not WizardSilent then
      MsgBox('请输入有效的 HTTP 或 HTTPS 服务地址。', mbError, MB_OK);
    Result := False;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not ValidServerUrl(ServerPage.Values[0]) then
    Result := '请填写有效的令通服务地址。静默安装可使用 /SERVERURL=http://服务器地址:30180。';
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  SetPreviousData(PreviousDataKey, 'ServerUrl', Trim(ServerPage.Values[0]));
end;

function SilentMode: Boolean;
var
  i: Integer;
begin
  Result := False;
  for i := 1 to ParamCount do
    if (ParamStr(i) = '/VERYSILENT') or (ParamStr(i) = '/SILENT') then
      Result := True;
end;

{ 检测 VC++ 2015–2022 x64 运行库是否已安装（注册表 + 系统 DLL 兜底） }
function IsVcRedistX64: Boolean;
var
  Dir: String;
  Installed: Cardinal;
begin
  Result := False;
  Dir := 'SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64';
  if RegKeyExists(HKEY_LOCAL_MACHINE, Dir) then begin
    if RegValueExists(HKEY_LOCAL_MACHINE, Dir, 'Installed') then begin
      RegQueryDWordValue(HKEY_LOCAL_MACHINE, Dir, 'Installed', Installed);
      Result := (Installed = 1);
    end;
  end;
  if not Result then
    Result := FileExists(ExpandConstant('{sys}\vcruntime140.dll'));
end;

procedure InstallVcRedist;
var
  Code: Integer;
  Redist: String;
  Ok: Boolean;
begin
  if IsVcRedistX64 then begin
    Log('VC++ x64 runtime already present; skip bundled redist.');
    Exit;
  end;
  Redist := ExpandConstant('{tmp}\vc_redist.x64.exe');
  if not FileExists(Redist) then begin
    Log('Bundled vc_redist.x64.exe missing; skip.');
    Exit;
  end;
  Log('Installing bundled VC++ x64 redistributable silently (/install /quiet /norestart)...');
  Ok := Exec(Redist, '/install /quiet /norestart', '', SW_SHOWNORMAL, ewWaitUntilTerminated, Code);
  if not Ok then
    Log('vc_redist launch failed.')
  else
    Log('vc_redist exit code=' + IntToStr(Code));
end;

{ 勾选开机自启时，向数据目录写入壳侧 meta 种子；单一状态源仍是壳内 meta（托盘开关同步注册表），
  安装器不直接写 Run 项，避免两套状态打架。 }
procedure SeedAutoStartMeta;
var
  MetaDir, MetaFile: String;
begin
  if not IsTaskSelected('startup') then Exit;
  MetaDir := ExpandConstant('{app}\data');
  MetaFile := MetaDir + '\shell-meta.json';
  if not DirExists(MetaDir) then CreateDir(MetaDir);
  { 内容纯 ASCII；第三参数为 UTF8 布尔，False 走 ANSI，避免 BOM 导致壳侧 JSON.parse 失败 }
  SaveStringToFile(MetaFile, '{"autoStart": true}', False);
  Log('Seeded autoStart meta: ' + MetaFile);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then begin
    if not SaveStringToFile(ExpandConstant('{app}\server-url.txt'), Trim(ServerPage.Values[0]), False) then
      RaiseException('无法保存令通服务地址。');
    InstallVcRedist;
    SeedAutoStartMeta;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Res: Integer;
  DataDir: String;
begin
  DataDir := ExpandConstant('{app}\data');

  if CurUninstallStep = usUninstall then begin
    KeepUserData := True;
    { 静默卸载不弹框：默认保留 data，避免 /VERYSILENT 卸载挂起；
      交互式卸载才询问保留/清除。 }
    if DirExists(DataDir) and not SilentMode then begin
      Res := MsgBox(
        '是否同时删除本地登录数据与加密索引（data 目录）？' #13#10 #13#10 +
        '是 = 删除 data 目录（登录态、本地索引不可恢复）；' #13#10 +
        '否 = 保留 data 目录（重装后可恢复）。',
        mbConfirmation, MB_YESNO);
      KeepUserData := (Res = IDYES);
    end;
  end;

  if CurUninstallStep = usPostUninstall then begin
    { 清理深链协议注册（当前用户） }
    RegDeleteKeyIncludingSubkeys(HKEY_CURRENT_USER, 'Software\Classes\lingtong');
    { 防御性清理开机自启 Run 项（正常由壳内托盘开关移除） }
    RegDeleteValue(HKEY_CURRENT_USER,
      'Software\Microsoft\Windows\CurrentVersion\Run', RunValueName);
    { 按选择清除用户数据 }
    if not KeepUserData then begin
      if DirExists(DataDir) then
        DelTree(DataDir, True, True, True);
    end;
  end;
end;
