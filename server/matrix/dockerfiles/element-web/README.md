# Element Web 定制层（canonical）

这是 Element Web 的唯一定制源码目录。它不改官方 React bundle，而是在官方镜像上叠加品牌资源和运行期补丁。

## 文件

```text
element-web/
├─ Dockerfile
├─ context/branding/
│  ├─ branding.css
│  ├─ patch.js
│  ├─ translations-zh.json
│  ├─ logo.svg
│  ├─ welcome.svg
│  ├─ favicon.ico
│  ├─ 24.png / 120.png / 144.png / 152.png / 180.png / 512.png / 1024.png
│  └─ vector-icons/
└─ templates/
   ├─ config.json.tpl
   ├─ index.html.tpl
   └─ manifest.json.tpl
```

## 改什么

| 需求 | 文件 |
|---|---|
| 品牌色、登录页、按钮、弹窗、侧栏、深色主题 | `context/branding/branding.css` |
| 隐藏语音/位置菜单、隐藏本地加密缓存提示、头像 12 色、隐藏“语音与视频”设置、消息操作栏重排 | `context/branding/patch.js` |
| 中文文案覆盖 | `context/branding/translations-zh.json` |
| 标题、图标、CSP、加载 CSS/JS | `templates/index.html.tpl` |
| homeserver、`server_name`、品牌名、功能开关 | `templates/config.json.tpl` |
| PWA manifest | `templates/manifest.json.tpl` |
| 品牌图标、登录背景、favicon | `context/branding/*.png`、`*.svg`、`favicon.ico` |

## 构建

在 ARM64 构建机上：

```bash
cd server/matrix/dockerfiles/element-web

docker buildx build --platform linux/arm64 \
  -t dsh-matrix/element-web-lingtong:1.12.36 \
  --load --provenance=false .
```

导出：

```bash
docker save dsh-matrix/element-web-lingtong:1.12.36 \
  | gzip -9 > dsh-matrix-element-web-lingtong-1.12.36-arm64.tar.gz
```

把 tar 放到 `server/matrix/images/`，更新 `SHA256SUMS`，再导入/升级。

## 部署

`templates/*.tpl` 由 `server/matrix/scripts/02-deploy.sh` 渲染成 ConfigMap，挂到 Element Web 容器。改模板后不需要重打镜像，重新部署即可。

`context/branding/*` 被 `Dockerfile` COPY 进镜像，改了必须重打。

## 注意

- `patch.js` 依赖 Element 1.12.36 的 DOM 和文案。升级 Element 后要重新核对 `aria-label`、菜单结构和设置页类名。
- `branding.css` 里的隐藏规则要谨慎加 `!important`，否则 Element 升级后可能失效或误伤。
- 不要在这里放上游 Element Web 源码；需要 fork React 时放 `vendor/element-web`。
- 不要把 `config.json` 的真实域名/密钥写死进镜像；用模板和 `.env`。
