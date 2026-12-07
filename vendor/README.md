# 上游源码（可选）

本目录用于放 Synapse、Element Web 的上游源码，二选一：

## 方案 A：Git submodule（推荐）

```bash
git submodule add https://github.com/element-hq/synapse.git vendor/synapse
git submodule add https://github.com/element-hq/element-web.git vendor/element-web

cd vendor/synapse && git checkout v1.166.0
cd ../element-web && git checkout v1.12.36
```

优点：版本可追溯、可看 diff、可切分支。缺点：内网克隆需要镜像或离线 bundle。

## 方案 B：release tarball + SHA256

```text
vendor/
├─ synapse-v1.166.0.tar.gz
├─ element-web-v1.12.36.tar.gz
└─ SHA256SUMS
```

优点：单文件、离线简单。缺点：没有 Git 历史，review 不方便。

## 当前事实

- 服务端没有改 Synapse 源码，只改配置；
- Element Web 没有改 React 源码，只做 CSS/DOM/模板 overlay；
- 所以本目录可以先为空。等真正要 fork React 组件或改 Synapse Python 时，再按上面任一方案引入。

## 不要做

- 不要把 `node_modules`、`dist`、`target` 一起提交；
- 不要把上游源码直接复制到 `server/matrix/dockerfiles/element-web` 里，overlay 和上游源码要分开。
