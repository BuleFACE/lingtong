'use strict';

/**
 * 加密消息本地索引服务（matrix-seshat 桥接层）。
 *
 * 装配方式（由总集成方在 src/main/index.js 里接入，本文件不修改 index/config/preload）：
 *
 *   const { installSeshat } = require('./desktop/seshat-service');
 *   const seshat = installSeshat({ ipcMain, logEvent, app, config,
 *     getPickleKey: platform.api.handlers.getPickleKey,
 *     createPickleKey: platform.api.handlers.createPickleKey });
 *   // 退出 / 登出 / 切号时：seshat.close();  删除某账号索引：seshat.deleteForUser(userId)
 *
 * IPC 协议（与 Element Desktop / Element Web bundle 内置 Seshat 管理器一致）：
 *   上行 ipcRenderer.send('seshat', { id, name, args })
 *   下行 webContents.send('seshatReply', { id, reply }) | { id, error: { message } }
 *
 * 落盘加密（P0 索引加密）：
 *  - 原生后端为 SQLCipher（rusqlite sqlcipher 特性；FTS 为 Tantivy），passphrase 经
 *    createDb(config.passphrase) 传入；实测无口令时 events.db 可被普通 sqlite 读出正文，
 *    带口令时普通 sqlite 报 "file is not a database"。
 *  - 口令派生：pickle key（platform-service 格式：32 字节随机数的 base64 字符串）→
 *    base64 解码回 32 字节原始材料 → hex 编码（64 位十六进制）作为 SQLCipher passphrase。
 *    派生过程固定写死在 derivePassphrase()，不随版本改动。
 *  - 密钥材料与 pickle key 同源：优先复用集成方注入的平台回调；未注入时本模块直接读写
 *    `userData/secure/pickle-<user>-<device>.bin`（safeStorage 加密落盘，0600），与
 *    platform-service 同一文件格式。
 *
 * 降级原则（不写明文消息内容到磁盘）：
 *  - native 缺失 / 加载失败：supportsEventIndexing() 回 false，主进程不崩、不阻塞登录。
 *  - safeStorage 不可用：**拒绝启用加密索引**（initEventIndex 回 error，
 *    supportsEventIndexing() 回 false），不退回明文库；搜索不可用不影响收发消息。
 *  - 每个 handler 全包 try/catch，异常只回 error reply，不向主进程冒泡。
 *
 * 旧格式迁移：
 *  - 当前方案目录旁置 sidecar `.lt-index-meta.json`，记录 `encrypted` / `scheme` / `migratedFrom`。
 *  - 旧版明文布局 `seshat/<user>/<device>`（无方案后缀）被识别后，新库走
 *    `seshat/<user>/<device>.<scheme>` 目录，旧目录 best-effort 清理；Element 从
 *    homeserver 回填历史，本地搜索待回填完成后恢复，不影响登录与收发。
 *  - 方案目录自身格式不对（无 sidecar 有数据 / encrypted:false / scheme 不匹配）时，
 *    该目录改名旁置为 `.legacy-<时间戳>` 后重建。
 *
 * 回滚（运维开关，非正常降级路径）：config.SESHAT_ENCRYPT === false 时不传入口令，
 *    打开明文库并在 sidecar 标注 encrypted:false；仅限排障 / 临时回滚，不得用于生产常态。
 *
 * 注：注入的 getPickleKey / createPickleKey 必须是同步内部回调（platform-service 内
 * 部函数），不是 ipcCall 的异步包装。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** sidecar 元数据文件名（与 seshat 自带的 meta.json / .managed.json 区分开）。 */
const SIDECAR_FILE = '.lt-index-meta.json';
/** 本侧索引格式方案版本号；改动派生/加密策略时递增。 */
const INDEX_SCHEME = 'lt-seshat-v1';

/** 文件名安全化：只保留 [A-Za-z0-9._-]，其余替换为 _；空串兜底为 anonymous。 */
function sanitize(name) {
  const s = String(name == null ? '' : name).replace(/[^A-Za-z0-9._-]/g, '_');
  return s || 'anonymous';
}

/** 定位随包携带的 native 资源目录（开发态取 appPath，打包态兜底取源码相对路径）。 */
function resolveNativeDir(app) {
  const candidates = [
    path.join(app.getAppPath(), 'resources', 'native', 'seshat'),
    path.join(__dirname, '..', '..', 'resources', 'native', 'seshat'),
  ];
  return candidates.find((p) => fs.existsSync(path.join(p, 'index.js'))) || candidates[0];
}

/** 按上游 seshat-config 构造分词配置；mode 仅接受 ngram / language。 */
function buildSeshatConfig(mode) {
  if (mode === 'ngram') {
    return { tokenizerMode: 'ngram', ngramMinSize: 2, ngramMaxSize: 4 };
  }
  return { tokenizerMode: 'language' };
}

/**
 * 由 pickle key 派生 SQLCipher passphrase。
 * 固定口径：base64 → 解码 32 字节原始材料 → hex 字符串（64 位十六进制）。
 * @param {string} pickleKeyB64 platform-service 格式的 pickle key（base64 of 32 bytes）
 * @returns {string}
 */
function derivePassphrase(pickleKeyB64) {
  return Buffer.from(String(pickleKeyB64), 'base64').toString('hex');
}

/**
 * 加载 native wrapper。失败返回 null（不抛），由调用方走降级路径。
 * @returns {{ Seshat: Function, SeshatRecovery: Function, ReindexError: Error } | null}
 */
function loadNative(app, logEvent) {
  const dir = resolveNativeDir(app);
  try {
    // 让 .node 旁置的依赖 DLL 能被加载器搜到（当前 6.0.1 无旁置 DLL，预留）。
    process.env.PATH = dir + path.delimiter + process.env.PATH;
    // eslint-disable-next-line global-require, import/no-dynamic-require
    const mod = require(path.join(dir, 'index.js'));
    if (!mod || typeof mod.Seshat !== 'function') {
      throw new Error('seshat wrapper missing Seshat export');
    }
    if (typeof logEvent === 'function') logEvent(`seshat.native loaded: ${dir}`);
    return { Seshat: mod.Seshat, SeshatRecovery: mod.SeshatRecovery, ReindexError: mod.ReindexError };
  } catch (err) {
    if (typeof logEvent === 'function') {
      logEvent(`seshat.native load failed: ${err && err.message ? err.message : err}`);
    }
    return null;
  }
}

function removeDirRecursive(dir, logEvent) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    if (typeof logEvent === 'function') {
      logEvent(`seshat.dir remove failed: ${dir} (${err && err.message})`);
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {{ ipcMain: import('electron').IpcMain, logEvent: Function,
 *           app: import('electron').App, config?: object,
 *           getPickleKey?: Function, createPickleKey?: Function,
 *           safeStorage?: import('electron').SafeStorage }} ctx
 * @returns {{ available: boolean, close: Function, deleteForUser: Function, stats: Function }}
 */
function installSeshat(ctx) {
  const { ipcMain, app, config } = ctx || {};
  const logEvent = typeof (ctx && ctx.logEvent) === 'function' ? ctx.logEvent : () => {};
  const safeStorage = (ctx && ctx.safeStorage) || require('electron').safeStorage;

  const enabled = !config || config.SESHAT_ENABLED !== false;
  // 运维回滚开关：false 时不传入口令（明文库，仅排障用）。默认启用加密。
  const encryptionEnabled = !config || config.SESHAT_ENCRYPT !== false;
  const native = enabled ? loadNative(app, logEvent) : null;
  const available = native !== null;

  /** @type {import('@matrix-org/seshat').Seshat | null} */
  let db = null;
  let currentUser = null;
  let currentDevice = null;
  let currentDir = null;
  let currentPassphrase = null;
  let lastMigratedFrom = null;

  function secureAvailable() {
    try {
      return !!(safeStorage && safeStorage.isEncryptionAvailable());
    } catch (_err) {
      return false;
    }
  }

  async function closeCurrent() {
    if (!db) return;
    const old = db;
    db = null;
    currentUser = null;
    currentDevice = null;
    currentDir = null;
    currentPassphrase = null;
    try {
      await old.shutdown();
    } catch (err) {
      logEvent(`seshat.close failed: ${err && err.message}`);
    }
  }

  /**
   * 当前方案的索引目录：设备目录名带方案后缀。旧版（明文）布局为
   * `seshat/<user>/<device>`，本版本永不打开该目录，只做识别与 best-effort 清理，
   * 从根上避开「旧目录句柄未释放、原地删除残留 meta.json」导致的 tantivy 打开失败。
   */
  function indexDir(userId, deviceId) {
    return path.join(
      app.getPath('userData'),
      'seshat',
      sanitize(userId),
      `${sanitize(deviceId)}.${INDEX_SCHEME}`,
    );
  }

  /** 旧版（升级前明文）布局目录。 */
  function legacyDir(userId, deviceId) {
    return path.join(
      app.getPath('userData'),
      'seshat',
      sanitize(userId),
      sanitize(deviceId),
    );
  }

  // ---- pickle key 解析（与 platform-service 同源材料） ----

  function secureDir() {
    return path.join(app.getPath('userData'), 'secure');
  }

  function pickleFile(userId, deviceId) {
    return path.join(
      secureDir(),
      `pickle-${sanitize(userId)}-${sanitize(deviceId)}.bin`,
    );
  }

  /**
   * 取当前账号的 pickle key：优先集成方注入的平台回调；否则直接读写 secure 目录。
   * @returns {string|null} base64 pickle key；不可用时回 null。
   */
  function resolvePickleKey(userId, deviceId) {
    if (typeof ctx.getPickleKey === 'function') {
      try {
        const existing = ctx.getPickleKey(userId, deviceId);
        if (existing) return existing;
      } catch (err) {
        logEvent(`seshat.pickle get (platform) failed: ${err && err.message}`);
      }
    }
    const file = pickleFile(userId, deviceId);
    try {
      if (fs.existsSync(file)) {
        return safeStorage.decryptString(fs.readFileSync(file));
      }
    } catch (err) {
      logEvent(`seshat.pickle read failed: ${err && err.message}`);
    }
    // 注入的创建回调优先（与平台同一套落盘口径）。
    if (typeof ctx.createPickleKey === 'function') {
      try {
        const created = ctx.createPickleKey(userId, deviceId);
        if (created) return created;
      } catch (err) {
        logEvent(`seshat.pickle create (platform) failed: ${err && err.message}`);
      }
    }
    // 本地兜底：生成 32 字节随机数，safeStorage 加密落盘（与 createPickleKey 同口径）。
    try {
      const key = crypto.randomBytes(32).toString('base64');
      const encrypted = safeStorage.encryptString(key);
      fs.mkdirSync(secureDir(), { recursive: true });
      fs.writeFileSync(file, encrypted, { mode: 0o600 });
      logEvent('seshat.pickle created (encrypted at rest)');
      return key;
    } catch (err) {
      logEvent(`seshat.pickle create failed: ${err && err.message}`);
      return null;
    }
  }

  // ---- sidecar 元数据（旧格式识别 / 迁移标记） ----

  function readSidecarMeta(dir) {
    try {
      const raw = fs.readFileSync(path.join(dir, SIDECAR_FILE), 'utf8');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_err) {
      return null;
    }
  }

  function writeSidecarMeta(dir, meta) {
    try {
      fs.writeFileSync(path.join(dir, SIDECAR_FILE), JSON.stringify(meta, null, 2), 'utf8');
    } catch (err) {
      logEvent(`seshat.sidecar write failed: ${err && err.message}`);
    }
  }

  function dirHasData(dir) {
    try {
      const entries = fs.readdirSync(dir).filter((n) => n !== SIDECAR_FILE);
      return entries.length > 0;
    } catch (_err) {
      return false;
    }
  }

  /**
   * 旧索引目录处置：优先改名旁置为 `<dir>.legacy-<时间戳>`，避免 Windows 上句柄
   * 刚释放时原地删除失败、残留 meta.json 导致新实例打开 tantivy 段文件报
   * PathDoesNotExist。改名重试 3 次仍失败再兜底原地删除。
   * @param {string} dir
   * @returns {Promise<string|null>} 归档路径；兜底删除时回 null。
   */
  async function archiveLegacy(dir) {
    if (!fs.existsSync(dir)) return null;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const archive = `${dir}.legacy-${stamp}`;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        fs.renameSync(dir, archive);
        return archive;
      } catch (err) {
        logEvent(`seshat.legacy rename attempt ${attempt + 1} failed: ${err && err.message}`);
        await sleep(200);
      }
    }
    removeDirRecursive(dir, logEvent);
    fs.mkdirSync(dir, { recursive: true });
    return null;
  }

  /** 清扫同目录下历史 `.legacy-*` 归档（best effort，删不掉就留到下次启动）。 */
  function sweepLegacyArchives(dir) {
    try {
      const parent = path.dirname(dir);
      const base = path.basename(dir);
      for (const name of fs.readdirSync(parent)) {
        if (name.startsWith(`${base}.legacy-`)) {
          removeDirRecursive(path.join(parent, name), logEvent);
        }
      }
    } catch (_err) {
      /* 非关键路径，忽略 */
    }
  }

  // ---- 各 IPC 方法实现；返回值透传上游 wrapper 形状，异常由外层统一捕获 ----

  const handlers = {
    supportsEventIndexing: () => available && (!encryptionEnabled || secureAvailable()),

    async initEventIndex(args) {
      if (!available || !native) throw new Error('seshat native unavailable');
      const userId = args[0];
      const deviceId = args[1];
      // 上游 args[2] 为 tokenizerMode（'ngram' | 'language'）；若传入数字（sizeLimit 口径）则忽略。
      const tokenizerArg = args[2];
      const tokenizerMode = tokenizerArg === 'ngram' || tokenizerArg === 'language' ? tokenizerArg : undefined;

      // 重复 init：先关闭旧索引，避免句柄/目录占用。
      await closeCurrent();

      const dir = indexDir(userId, deviceId);
      fs.mkdirSync(dir, { recursive: true });

      let passphrase = null;
      if (encryptionEnabled) {
        if (!secureAvailable()) {
          throw new Error('safeStorage unavailable: encrypted event index disabled');
        }
        const pickle = resolvePickleKey(userId, deviceId);
        if (!pickle) {
          throw new Error('pickle key unavailable: encrypted event index disabled');
        }
        passphrase = derivePassphrase(pickle);
      }

      // 旧格式识别：
      //  A. 旧版明文布局 `seshat/<user>/<device>`（无方案后缀）有数据 → 换目录启用新库，
      //     旧目录 best-effort 清理；
      //  B. 当前方案目录内无 sidecar 且已有数据，或 sidecar 标注 encrypted:false /
      //     方案不匹配 → 该目录归档旁置后重建。
      let migratedFrom = null;
      const meta = readSidecarMeta(dir);
      const oldLayout = legacyDir(userId, deviceId);
      const oldLayoutHasData = fs.existsSync(oldLayout) && dirHasData(oldLayout);
      const schemeLegacy =
        (!meta && dirHasData(dir)) ||
        (meta && meta.encrypted === false) ||
        (meta && meta.scheme !== INDEX_SCHEME);
      if (schemeLegacy) {
        // 当前方案目录本身格式不对（无 sidecar 有数据 / 标注明文 / 方案不匹配）：归档旁置后重建。
        migratedFrom = meta && meta.encrypted === false ? 'plaintext-flagged' : 'plaintext-v0';
        logEvent(`seshat.legacy index in scheme dir discarded (${migratedFrom}), rebuilding encrypted store`);
        if (dirHasData(dir)) {
          const archived = await archiveLegacy(dir);
          if (archived) logEvent(`seshat.legacy archived to ${archived}`);
          sweepLegacyArchives(dir);
          fs.mkdirSync(dir, { recursive: true });
        }
      } else if (oldLayoutHasData) {
        // 旧版明文布局目录存在：新库走方案后缀目录，旧目录只做识别与 best-effort 清理，
        // 不动当前方案目录里的已有加密索引。
        migratedFrom = 'plaintext-v0';
        logEvent('seshat.legacy plaintext layout detected, encrypted store kept under scheme dir');
      }

      const dbConfig = buildSeshatConfig(tokenizerMode);
      if (passphrase) dbConfig.passphrase = passphrase;

      const instance = new native.Seshat(dir, dbConfig);
      db = instance;
      currentUser = sanitize(userId);
      currentDevice = sanitize(deviceId);
      currentDir = dir;
      currentPassphrase = passphrase;
      lastMigratedFrom = migratedFrom;

      writeSidecarMeta(dir, {
        encrypted: !!passphrase,
        scheme: INDEX_SCHEME,
        createdAt: new Date().toISOString(),
        userId: currentUser,
        deviceId: currentDevice,
        migratedFrom,
      });

      // 旧版明文目录 best-effort 清理：跨版本升级时旧进程已退出、句柄释放；
      // 同进程切号等句柄未释放场景删除失败会留到下次启动，不阻塞新库启用。
      if (oldLayoutHasData) {
        removeDirRecursive(oldLayout, logEvent);
      }
      return { wasRecreated: !!migratedFrom };
    },

    async closeEventIndex() {
      await closeCurrent();
    },

    async deleteEventIndex() {
      await closeCurrent();
      if (currentDir) removeDirRecursive(currentDir, logEvent);
    },

    async isEventIndexEmpty() {
      if (!db) return true;
      return db.isEmpty();
    },

    async isRoomIndexed(args) {
      if (!db) return false;
      return db.isRoomIndexed(args[0]);
    },

    addEventToIndex(args) {
      if (!db) return;
      db.addEvent(args[0], args[1] || {});
    },

    async deleteEvent(args) {
      if (!db) return false;
      return db.deleteEvent(args[0]);
    },

    async commitLiveEvents() {
      if (!db) return null;
      // force=true：非强制提交会被限流延后刷新搜索索引（实测非 force 时事件已落库但
      // search 召回 0）。单人桌面壳没有限流必要，强制提交后再 reload，保证刚发的消息可搜。
      const ret = await db.commit(true);
      try {
        db.reload();
      } catch (_err) {
        /* reload 失败不影响提交本身 */
      }
      return ret;
    },

    async searchEventIndex(args) {
      if (!db) return { count: 0, results: [] };
      const [searchTerm, roomId, limit] = args;
      const query = { search_term: searchTerm };
      if (roomId) query.room_id = roomId;
      if (Number.isFinite(limit)) query.limit = limit;
      return db.search(query);
    },

    async addHistoricEvents(args) {
      if (!db) return false;
      return db.addHistoricEvents(args[0], args[1] || null, args[2] || null);
    },

    async addCrawlerCheckpoint(args) {
      if (!db) return false;
      return db.addCrawlerCheckpoint(args[0]);
    },

    async removeCrawlerCheckpoint(args) {
      if (!db) return false;
      return db.removeCrawlerCheckpoint(args[0]);
    },

    async loadFileEvents(args) {
      if (!db) return [];
      const arg = args[0];
      if (arg && typeof arg === 'object') return db.loadFileEvents(arg);
      return db.loadFileEvents({ roomId: args[1] });
    },

    async loadCheckpoints() {
      if (!db) return [];
      return db.loadCheckpoints();
    },

    async getStats() {
      if (!db) return { size: 0, eventCount: 0, roomCount: 0 };
      return db.getStats();
    },

    async getUserVersion() {
      if (!db) return 0;
      return db.getUserVersion();
    },

    async setUserVersion(args) {
      if (!db) return;
      await db.setUserVersion(args[0]);
    },
  };

  if (ipcMain) {
    ipcMain.on('seshat', (event, payload) => {
      const replyOk = (id, reply) => {
        try {
          event.sender.send('seshatReply', { id, reply });
        } catch (_err) {
          /* 渲染侧已销毁，忽略 */
        }
      };
      const replyErr = (id, err) => {
        const message = err && err.message ? err.message : String(err);
        logEvent(`seshat.ipc error: ${message}`);
        try {
          event.sender.send('seshatReply', { id, error: { message } });
        } catch (_err) {
          /* 渲染侧已销毁，忽略 */
        }
      };

      if (!payload || typeof payload !== 'object') {
        replyErr(null, new Error('malformed seshat payload'));
        return;
      }
      const { id, name } = payload;
      const args = Array.isArray(payload.args) ? payload.args : [];
      const handler = handlers[name];
      if (!handler) {
        replyErr(id, new Error('Unknown IPC Call: ' + name));
        return;
      }
      Promise.resolve()
        .then(() => handler(args))
        .then((reply) => replyOk(id, reply))
        .catch((err) => replyErr(id, err));
    });
  }

  return {
    /** native 是否可用（false 时 Element 自动退回 Web 行为）。 */
    available,
    /** 关闭当前索引实例（幂等）。退出 / 登出 / 切号时调用。 */
    close: () => {
      void closeCurrent();
    },
    /** 删除指定账号的整个索引目录；若正是当前账号，先关闭再删。 */
    deleteForUser: (userId) => {
      const safe = sanitize(userId);
      if (currentUser === safe) void closeCurrent();
      const userDir = path.join(app.getPath('userData'), 'seshat', safe);
      removeDirRecursive(userDir, logEvent);
    },
    /** 只读状态快照（供集成方巡检/诊断，不含消息内容）。 */
    stats: () => ({
      available,
      encryption: encryptionEnabled ? 'sqlcipher-passphrase' : 'plaintext-rollback',
      secureAvailable: secureAvailable(),
      currentUser,
      currentDevice,
      hasIndex: db !== null,
      migratedFrom: lastMigratedFrom,
    }),
  };
}

module.exports = { installSeshat, sanitize, derivePassphrase, INDEX_SCHEME, SIDECAR_FILE };
