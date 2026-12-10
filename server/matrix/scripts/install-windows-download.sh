#!/usr/bin/env bash
set -euo pipefail

base=$1
assets=$2
target="$base/downloads"
index="$base/config/element/index.html"
nginx="$base/config/element/nginx-lt.conf"

# 先验证下载目录与两个入口模板，再更新对外可见文件。
(cd "$assets" && sha256sum -c LingTong-Windows-x64.exe.sha256)
grep -qi '</head>' "$index"
grep -Eq '^[[:space:]]*location[[:space:]]+/[[:space:]]*\{' "$nginx"
install -d -m 0755 "$target"
for file in index.html download.css download.js browser-entry.js LingTong-Windows-x64.exe LingTong-Windows-x64.exe.sha256; do
    if ! cmp -s "$assets/$file" "$target/$file"; then
        install -m 0644 "$assets/$file" "$target/$file.tmp"
        mv "$target/$file.tmp" "$target/$file"
    fi
done

# 复用当前 Element 页面和代理配置，保留部署原有的业务路由及前端资源版本。
if ! grep -Fq '/downloads/browser-entry.js' "$index"; then
    awk 'tolower($0) ~ /<\/head>/ { print "    <script src=\"/downloads/browser-entry.js\"></script>" } { print }' "$index" > "$index.tmp"
    chmod 0644 "$index.tmp"
    mv "$index.tmp" "$index"
fi

if ! grep -Fq '# Lingtong Windows downloads' "$nginx"; then
    awk '
        /^[[:space:]]*location[[:space:]]+\/[[:space:]]*\{/ && !added {
            print "    # Lingtong Windows downloads"
            print "    location = /downloads { return 302 /downloads/; }"
            print "    location = /downloads/LingTong-Windows-x64.exe {"
            print "        default_type application/octet-stream;"
            print "        add_header Content-Disposition attachment;"
            print "        add_header Cache-Control no-store;"
            print "        try_files $uri =404;"
            print "    }"
            print "    location ^~ /downloads/ {"
            print "        add_header Cache-Control no-store;"
            print "        try_files $uri $uri/ =404;"
            print "    }"
            print ""
            added = 1
        }
        { print }
    ' "$nginx" > "$nginx.tmp"
    chmod 0644 "$nginx.tmp"
    mv "$nginx.tmp" "$nginx"
fi
