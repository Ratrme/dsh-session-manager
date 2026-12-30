# dsh-session-manager

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）会话管理插件：按工作区分组列出会话，支持归档 / 取消归档，删除的会话先进入插件自己的回收站，可还原或永久清理；永久删除还可清理该会话的本地附件、缓存和它新建的工作区文件。

插件作为设置页面的一个顶级分区出现，不改变宿主原有行为。归档、删除、还原与永久删除会修改真实会话数据，请谨慎操作。

## 功能特性

- **未归档 / 归档 / 回收站三页签**：设置 → 会话管理 提供三个页签。
- **按工作区分组的卡片**：未归档与归档页按工作区分组展示。
- **删除先进入回收站**：未归档页提供「归档」；归档页提供「取消归档」「删除」，侧栏归档行和搜索结果提供同样的删除入口。点击「删除」只把会话移入回收站，确认框会说明这一点。
- **回收站入口**：
  - 设置 → 会话管理 → 「回收站」页签；
  - 侧栏「工作区」标题栏、添加工作区按钮旁的垃圾桶图标，点击在弹窗中打开同一个回收站。
- **回收站可还原**：还原会将会话目录、项目缓存记录和工作区登记放回原处，并恢复删除前的已归档 / 置顶状态。
- **回收站保留期**：可选 3 天 / 7 天 / 30 天 / 永久保留，默认 7 天；从移入回收站的时间开始计时。到期自动清理，也可手动逐条永久删除或「清空回收站」。
- **永久删除前先看清单**：确认弹窗会列出将清理的工作区文件，并按目录分组（例如 `.site-check/`、`.site-check/chrome-profile/`、工作区根目录）；文件较多的目录默认收起，可展开逐个勾选，也可勾选整个目录或「全选可清理项 / 取消全选」。未勾选、后来被改过或原本就存在的文件不会被删。
- **会话产出的其他文件也会被找到**：除了文件工具直接新建的文件，还会根据会话日志里的工具执行时间窗，找出会话通过 shell 命令、脚本、浏览器自动化等在工作区内新建的文件（例如截图、报告、下载的脚本和临时浏览器目录）；会话新建的目录内由后台进程继续写出的文件（例如浏览器 profile、缓存）也会按目录归属列入清单。这类文件默认不勾选，核对后再选；自动清理只删除已确认无误的新建文件。
- **DSH 本地数据清理**：永久删除会移除会话目录、项目缓存记录、仅被该会话使用的附件对象，并清空可重建的请求图片缓存。
- **工作区产出记录**：新版本启用后，会话每完成一轮，插件就会根据 DSH 的改动文件汇总，把该会话新建 / 修改的文件记入自身账本（不依赖插件外的地方保存）。
- **实时刷新**：归档 / 取消归档 / 移入回收站 / 还原 / 永久删除都经 registry 官方机制或 domain 写链同步，左栏和页面即时刷新。

## 安装

通过官方 CLI 把插件安装到某个 profile：

```sh
dsh plugin --profile <profile> add @ratrme/dsh-session-manager
```

或在 DSH 插件页中安装包名 `@ratrme/dsh-session-manager`（可写明版本，例如 `@ratrme/dsh-session-manager@1.2.2`）。

支持的 DSH 版本：`>=0.4.0-rc.2`（暂不设上限；当前在 DSH 0.4.0-rc.2 上验证）。

## 使用

打开 **设置 → 会话管理**：

- 「未归档」页签中，会话右侧只有 **归档**。
- 「归档」页签中，可逐条 **取消归档** 或 **删除**（移入回收站）。
- 「回收站」页签中：
  - 顶部可选择自动清理保留期（3 天 / 7 天 / 30 天 / 永久保留），并提供「清空回收站」；
  - 每个已删除会话可 **还原** 或 **永久删除**；
  - 永久删除 / 清空回收站前会弹出确认清单，列出该会话新建且仍可清理的工作区文件。账本中新建且未被修改的文件默认勾选；由旧会话日志推断出的候选文件默认不勾选，需要你手工勾选确认；
  - 确认后执行不可恢复的清理。

也可以点击侧栏「工作区」标题栏垃圾桶图标，在弹窗中完成同样的回收站操作。

### 永久删除的清理范围

| 内容 | 处理方式 |
| --- | --- |
| 会话目录（`~/.dsh/sessions/<项目>/<会话ID>/` 及其中日志等文件） | 一定删除 |
| 项目缓存记录（`~/.dsh/storages/session_projcache/sessions/<会话ID>.json`） | 一定删除 |
| 会话附件对象（`~/.dsh/attachments/v1/` 下的图片对象、文件对象、文件引用） | 只删除仅被当前会话引用、其他会话都不再使用的对象；如果有其他会话日志读不出来，则整次跳过附件清理 |
| 请求图片缓存（`~/.dsh/cache/attachments/request-images/`） | 清空，DSH 后续按需重建 |
| 工作区文件 | 只删除清单中勾选且当前仍存在的文件；会话新建且创建后未被修改的默认勾选，之后被其他会话或你修改过的显示为保留。删空的目录会一并收掉 |

### 工作区文件是如何判定的

- 新开始的会话会由插件记录每轮改动：`workspace/changes` 事件仅存在于 DSH 内存，插件在它出现后立即把摘要写入 `~/.dsh/session-manager/journal/<会话ID>.json`。
- 记录判断“新建 / 修改 / 删除”依赖 DSH 的 diff 结果：`before=false, after=true` 记为新建；`before=true` 记为修改。`workspace-changes` 覆盖不到的操作（例如非 git 工作区里只由 shell 命令生成的文件）不会被自动算作新建文件。
- 还原后账本保留，再次删除仍可使用。
- 升级前已存在的老会话没有账本：插件会从会话日志里的写文件工具调用（补丁的 `Add File` / `Move to`、`write` / `edit` 等工具的目标路径）推断候选文件，**默认不勾选**，由你确认。日志里读取过的文件、只是被修改的已存在文件、shell 命令产物不会成为候选。
- 工作区之外的文件从不加入清单；工作区根目录由会话记录的工作区路径决定，相对路径解析后必须仍在根目录内。

## API

宿主半侧在 `/session-manager/api/*` 注册以下 JSON 接口：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/session-manager/api/list` | 列出全部未归档 / 归档会话（按工作区分组） |
| `POST` | `/session-manager/api/archive` | 归档一个会话；`{ sessionId, archived? }` |
| `POST` | `/session-manager/api/unarchive` | 取消归档；`{ sessionId }` |
| `POST` | `/session-manager/api/delete` | **移入回收站**（软删除）；`{ sessionId }`，响应含 `trashed: true` |
| `POST` | `/session-manager/api/deleteArchived` | 批量将归档会话移入回收站；`{ workspaceId? }`（缺省全部工作区） |
| `GET` | `/session-manager/api/trash` | 回收站列表与当前保留期：`{ items, retentionDays }`，并顺带触发到期自动清理 |
| `POST` | `/session-manager/api/trash/settings` | 设置保留期；`{ retentionDays: 3 \| 7 \| 30 \| 0 }`，`0` 表示永久保留 |
| `POST` | `/session-manager/api/trash/preview` | 取得永久删除清单；`{ ids: string[] }`，返回每条会话的 `workspaceFiles`（含 `selected` / `locked` / `source` / `note`） |
| `POST` | `/session-manager/api/trash/purge` | 永久删除；`{ selections: [{ id, files: string[] }] }`，`files` 为勾选的工作区相对路径；返回每条会话的 `deletedFiles` / `skippedFiles` / `warnings` |
| `POST` | `/session-manager/api/trash/restore` | 还原已删除会话；`{ id }` |

## 数据目录

```
~/.dsh/session-manager/
  settings.json                保留期设置（默认 7 天）
  trash/<sessionId>/
    meta.json                  工作区、标题、删除时间、删除前归档 / 置顶状态等
    session/                   被移入回收站的会话内容目录
    projcache.json             原项目缓存记录
  journal/<sessionId>.json     该会话的产出账本（每轮改动、哈希、是否新建）
```

## 项目结构

```
src/
  index.js          宿主半侧入口：注册 HTTP API、事件监听和保留期定时器
  core.js           fs 适配层：读写 workspace.json（含 v3 环境目录映射）、projcache、会话目录查找
  domain.js         纯函数领域层（列表投影、归档、删除等），白盒可测
  paths.js          与 DSH projectKey / encodeSegment 一致的目录名编码
  session-log.js    会话日志多帧 Zstandard 扫描解码、附件 ID 提取、旧会话写文件路径提取
  journal.js        每会话产出账本的读写、哈希校验、候选文件推导
  tracker.js        监听 workspace/changes 事件并写入产出账本
  trash.js          回收站移入 / 还原、保留期、预览、永久清理（会话 / 附件 / 缓存 / 工作区文件）
  client/index.js   浏览器半侧：设置页三页签、侧栏垃圾桶入口、回收站弹窗与确认清单
lib/                构建产物：lib/client.js（客户端懒加载 CJS 工厂 bundle）、lib/types/
scripts/
  build-client.mjs  生成 lib/client.js
tests/
  client-behavior.test.mjs    客户端注册、弹窗、清单交互测试
  trash-behavior.test.mjs     回收站、账本、日志解析、附件 / 文件清理测试
  host-api-behavior.test.mjs  宿主入口 API 生命周期与设置测试（用桩替换 DSH 专有导入）
cordis.patch.yml     bundle patch：让宿主 Loader 激活本插件
```

## 开发

### 构建客户端 bundle

```sh
npm run bundle:client
```

`lib/client.js` 由 `src/client/index.js` 经 `scripts/build-client.mjs` 包装生成（DSH 官方 preset 无法构建仓库外插件，因此手动复刻其懒加载工厂格式）。

### 测试

```sh
npm test
```

## 已知限制

- **客户端 bundle 不能用 DSH 官方 preset 构建**：本插件使用自己的极简包装脚本手工生成客户端 bundle。
- **搜索结果删除按钮的宿主兼容性**：DSH 的侧栏搜索结果没有行操作插槽，删除按钮追加在宿主「取消归档」按钮之后，并从当前行的 React 状态读取精确会话 id；读不到时保持隐藏，不会按同名标题猜测。未来 DSH 修改该 DOM / React 结构时可能只影响这个入口，普通工作区行仍走稳定插槽。
- **产出记录依赖 DSH 的 workspace-changes**：账本只记录该服务上报并通过 diff 判定为新建 / 修改的文件。非 git 工作区里仅由 shell 命令生成的文件不会被自动记录；旧会话日志候选只包含文件工具写入的路径（补丁 `Add File` / `Move to` 和常见编辑工具），不包含 shell 命令产物。大文件（超过 64 MB）不参与哈希与自动清理。
- **旧会话候选需手动确认**：升级前已存在的会话没有账本，不会自动删除任何工作区文件；日志推断的候选默认不勾选，且自动到期清理永远不会选中它们。
- **只清理工作区内文件**：所有候选路径都必须是工作区根目录内的现有普通文件；工作区外的文件、目录本身、用户修改过的文件不会被删除。
- **附件清理是保守的**：任何其他会话日志读取或解析失败时，整次跳过附件对象清理并给出警告，只清请求图片缓存和会话自身数据。
- **搜索索引**：`~/.dsh/cache/session-search` 的 SQLite 索引不做手工修改，由 DSH 自行维护。
- **运行中的当前会话**：建议只删除已结束 / 归档的会话；对仍在活跃运行并持续写日志的会话执行移入回收站或永久删除不属于推荐用法。
- **谨慎操作**：永久删除不可恢复，请确认清单后再执行。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
