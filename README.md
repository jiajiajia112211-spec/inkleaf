# 墨页（InkLeaf）· iOS 小说 / 漫画阅读器 PWA

一个**本地优先、离线可用、零框架、零外部请求**的 iOS 阅读器 PWA：把 TXT / EPUB 小说与 ZIP / CBZ 漫画放进浏览器本机，像 App 一样从主屏幕启动阅读。

- 线上地址：<https://jiajiajia112211-spec.github.io/inkleaf/>
- 版本：`1.0.2`（`sw.js` 缓存名 `inkleaf-shell-v1.0.2`；更新流程见「更新日志」）
- 纯静态多文件站点：原生 ES Modules + CSS 变量，**没有构建步骤、没有 npm 运行时依赖、没有 CDN / 在线字体 / 统计脚本**。

---

## 功能清单

**书库与导入**

- 书架：网格 / 列表两种视图、5 种排序（最近阅读 / 最近添加 / 书名 / 作者 / 进度）、书名与作者搜索（命中高亮）、分组筛选（全部 / 未分组 / 自定义 / 私密）、继续阅读大卡、读完标记。
- 管理：长按或点按呼出 Action Sheet、书籍详情（改书名 ≤ 60 字 / 作者 ≤ 40 字）、新建 / 重命名 / 上下移 / 删除分组（≤ 20 个、名称 ≤ 12 字）、批量移动到分组、移入 / 移出私密分组、多选删除。
- 导入：`<input type="file" multiple>` 选文件，按**内容魔数嗅探**而非扩展名分派：TXT、EPUB（2 / 3）、ZIP / CBZ 漫画；扩展名与内容不符时按内容识别；ZIP 内多份 TXT 合并为一本。
- 编码与分章：TXT 依次尝试 BOM → UTF-8 严格校验 → GB18030 回退；自动识别「第 N 章 / 楔子 / 序章 / 番外」等标题，无标题时按约 4000 字兜底切块。
- EPUB：`container.xml → OPF → spine / nav(NCX)`；XHTML 白名单净化重建（移除脚本、事件属性、外链与远程图片）；本地插图存 `assets` 并以 blob URL 显示；DRM（`encryption.xml`）明确拒绝；封面缺省时以正文首图兜底。
- 漫画：自然排序（`page2 < page10`）、过滤 `__MACOSX` / 隐藏文件 / `Thumbs.db`、逐页存储、Canvas 生成封面缩略图。
- 安全与原子性：单事务 `putMany` 写入，失败回滚不留半本书；按 `format\0title\0size` 去重；限制：TXT 30MB、EPUB 100MB、漫画 300MB 且 ≤ 2000 页；不支持格式（MOBI / PDF / RAR / 加密 EPUB）、空文件、损坏 ZIP 给出明确中文原因且不影响同批其他文件；导入面板逐文件百分比与阶段文字、可取消剩余。
- 首次空库自动导入两本**原创示例书**：《纸上的灯.txt》（三章）与《灯与狐狸.cbz》（8 页 Canvas 绘制分镜），完全由 `js/samples.js` 运行时生成，仓库不落盘电子书。

**阅读器**

- 文字书：CSS 多列分页（可调字号 14–36、行高 1.2–2.4、段间距、页边距 12–48、字体、缩进、两端对齐、亮度遮罩），默认用逻辑定位器 `{chapter, block, char}` 记录位置，**不按页码**——改字号 / 横竖屏 / 换主题后仍回到同一句。
- 翻页：滑动 / 覆盖 / 淡入 / 上下滚动四种方式；三种点击区（左右 / 反向左右 / 上下三分）；章末自动衔接下一章，首末边界回弹；横向拖拽跟手（超过 25% 或足够速度才翻页）。
- 上下滚动：章节窗口式挂载（当前章前后各 1 章、保留 5 章），拼接时校正 `scrollTop`。
- 漫画：适宽 / 适高 / 完整三种适配；条漫页内上下滚动；前后预读 1–4 页、离屏释放 blob；双击 2.2× 与双指 1×–4× 缩放，放大后拖动平移不翻页；双页仅横屏且屏宽 > 700px 时生效；日漫方向（rtl）同时翻转点击分区、拖拽方向与页面顺序。
- HUD：顶栏返回 / 书名 / 更多菜单（书籍详情、无痕阅读、漫画双页）；底栏进度条（可拖动，气泡显示章节或页）、章节 / 页码信息、五个工具（目录、书签、夜间、样式、设置）；1.2 秒无操作自动收起，轻点内容区唤醒。
- 目录：左抽屉，层级缩进（lvl-1 / lvl-2）、当前章节高亮居中；书签：摘录 ≤ 24 字并记录来源，可在「足迹」中跳转或删除；无痕阅读时禁止添加书签。
- 主题：应用外观浅色 / 深色 / 跟随系统三态；阅读区 6 套主题（纸白 / 米黄 / 豆绿 / 夜间 / 纯黑 / 自定义），正文、HUD、面板、目录一致生效；夜间按钮在最近浅色主题与夜间之间切换。
- 打开新书可选择「回到上次位置」或「从头开始」；读完自动标记「已读完」。

**足迹与统计**

- 三格统计（累计阅读 / 已读完 / 书签）、本周 7 天柱状图、最近阅读横滚、书签列表。
- 计时口径：15 秒累加一次，单次上限 20 秒；页面不可见、锁屏、无痕阅读期间不计。

**隐私模式**

- 应用锁：4 位或 6 位数字密码，PBKDF2-SHA256（100,000 次、16 字节随机盐），`kv` 只存盐与哈希；自绘数字键盘（错误抖动、5 次错误冷却 30 秒）；冷启动与返回前台按「自动锁定」时长重新验证；修改 / 关闭密码需验证原密码；支持在「我的 → 应用锁 → 立即锁定」手动上锁。
- 面容 / 指纹（可选）：仅当平台认证器可用且注册成功时显示开关，任何一步失败都静默回落数字密码，并在设置项说明原因。
- 忘记密码：两步确认（含输入「清空」）后删除整个数据库并回到初始状态——本机没有后门，也没有云端找回。
- 私密分组：需要应用锁，锁定态不进「全部」、搜索、足迹、统计、继续阅读与备份；只显示占位卡；解锁仅在当前会话有效，重新锁定 / 立即锁定 / 后台超时后立即隐藏。
- 无痕阅读：开启前为当前进度拍快照，期间不写进度、书签、统计与最近阅读，退出时还原；HUD 顶部显示「无痕」标识。
- 隐私封面三档：关 / 仅私密分组 / 全部（纯色书脊 +「•••」）。
- 应用切换遮罩：切到后台瞬间以 `html.privacy-mask` + `#privacy-mask` 盖住界面，应用切换器快照里不出现书名、封面与正文。

**数据与备份**

- IndexedDB 库 `inkleaf` v1：`books / contents / assets / pages / bookmarks / groups / kv`；一次导入成功后调用 `navigator.storage.persist()` 申请持久化，并在「我的」显示存储用量与是否已持久化。
- 导出备份 JSON：包含设置、统计、分组与每本书的进度 / 书签 / 分组 / 最近阅读；**不含密码、盐与哈希、私密分组书籍、书籍文件本身**。
  - 应用到主屏幕时优先调起 `navigator.share`（可存到「文件」），否则回退为下载 `墨页备份-YYYYMMDD-HHmm.json`；开启应用锁时导出前需验证密码。
- 恢复备份：先展示备份时间与条目数量摘要并确认；设置与统计覆盖、分组合并（重名复用）、书籍按 `format\0title\0size` 匹配，进度按 `updatedAt` 新者胜，书签按 `createdAt + label` 去重；未匹配的书进入 `kv.pending`，之后导入同一本书时自动套用。
- 校验书库：分批清理已不存在书籍留下的孤儿 `contents / assets / pages / bookmarks`；非法备份、超配额写入均给出明确中文提示且不破坏现有数据。

**PWA 与更新**

- `manifest.webmanifest`：`display: standalone`、`start_url: "./"`、`scope: "./"`、192 / 512 / maskable 图标（不锁方向，允许横屏漫画阅读）；`apple-mobile-web-app-*` meta；`viewport-fit=cover` + `env(safe-area-inset-*)` 安全区适配，`100dvh` 布局；竖屏与横屏都铺满整屏（桌面居中的手机画框仅对鼠标精确指针设备生效）。
- Service Worker：`PRECACHE` 27 项（页面、样式、16 个 JS 模块、fflate、图标），安装不自动接管，等待用户点击「新版本已就绪 · 立即更新」后 `SKIP_WAITING` → `controllerchange` → 重载；导航请求离线回退 `./index.html`；激活时清理旧 `inkleaf-*` 缓存。
- 启动：内联纸色启动占位（冷启动不闪白屏）、非主屏首次访问显示「添加到主屏幕」引导条（7 天内不重复提示），主屏模式不再出现。

---

## 本地预览

Service Worker 只在安全上下文（HTTPS 或 localhost）注册，**直接双击 `file://` 打开仅能看界面，不能离线**。

```bash
# 方式一：Python
python -m http.server 8080
# 方式二：Node
npx serve -l 8080 .
```

然后访问 `http://localhost:8080/`（桌面浏览器建议用开发者工具切到手机视口，390×844 或 402×874）。

---

## 测试与验收

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 单元测试（纯逻辑） | `node --test tests/*.test.mjs` | **18 项全部通过** |
| 无头浏览器端到端冒烟 | 先 `python -m http.server 8080`，再 `node tools/e2e.mjs http://127.0.0.1:8080/` | **44 项全部通过** |
| 界面截图 | `docs/screenshots/` | 16 张（390×844 与 402×874 各 8 张） |

- `tests/ink.test.mjs` 覆盖：自然排序、漫画条目过滤（`__MACOSX` / 隐藏文件）、文件名清理、编码判定（UTF-8 BOM / UTF-16LE / GBK 字节）、文本规范化、章节正则与自动分章偏移、4000 字兜底切块、短文单章、元数据提取、字数权重进度、EPUB 路径解析与图片地址分类、属性白名单、EPUB 嗅探、备份校验与统计归一、格式化与高亮。
- `tools/e2e.mjs` 使用无头 Chromium（iPhone 390×844 视口、移动端 UA、触摸启用）在**真实页面**上走完整流程：冷启动与示例书自动导入 → 文字书分页 / 翻页 / 目录跳转 / 书签落库 / 样式面板 / 夜间切换 / 阅读设置面板 → 关闭写回进度并验证重新打开回到第三章 → 漫画加载与翻页 → 真实 `setInputFiles` 导入 UTF-8 TXT 与运行时生成的极简 EPUB（验证脚本 / `onclick` 被净化、本地图转 blob、外链移除）→ 恢复备份（进度 / 分组 / 统计 / 书签合并）→ 搜索过滤 → 「我的」与「足迹」渲染 → 导出备份下载并校验 JSON → 应用锁设置密码 → 手动上锁 → 输入密码解锁 → Service Worker 激活、缓存名 `inkleaf-shell-v1.0.2` 与 27 项缓存 → **全新浏览器上下文**验证首次安装 `clients.claim()` 不触发页面刷新 → `setOffline(true)` 后重载仍先锁屏、解锁后书库可用 → **844×390 横屏**验证书架与漫画阅读器铺满整屏（无桌面画框）→ 1280×900 鼠标环境仍为居中手机画框 → 用 CDP `setSafeAreaInsetsOverride` 模拟 62/34 安全区，验证书架标题、底部 Tab 与阅读器页眉页脚均避开状态栏与 Home 横条 → 全程零 `console.error` / `pageerror`。
  - 该脚本是开发工具，依赖本机已安装的 Playwright Chromium；可用环境变量 `PLAYWRIGHT_MODULES` 指向含 `playwright-core` 的 `node_modules`，不随站点发布。
- 验收明细、视口、截图清单与已知问题：见 [`docs/验收记录.md`](docs/验收记录.md)。
- 真机专属项（主屏独立全屏、应用切换器快照、刘海 / 灵动岛安全区、面容认证）无法在无头环境中替真机验证，已在验收记录中单列，按第 10.7 节要求在 iPhone 上复核。

### 截图

| 屏幕 | 390×844 | 402×874 |
| --- | --- | --- |
| 书架 | `docs/screenshots/01-library.png` | `docs/screenshots/01-library-402x874.png` |
| 文字阅读 | `docs/screenshots/02-reader-text.png` | `docs/screenshots/02-reader-text-402x874.png` |
| 样式面板 | `docs/screenshots/03-reader-style.png` | `docs/screenshots/03-reader-style-402x874.png` |
| 目录 | `docs/screenshots/04-reader-toc.png` | `docs/screenshots/04-reader-toc-402x874.png` |
| 漫画 | `docs/screenshots/05-reader-comic.png` | `docs/screenshots/05-reader-comic-402x874.png` |
| 我的 | `docs/screenshots/06-me.png` | `docs/screenshots/06-me-402x874.png` |
| 深色书架 | — | `docs/screenshots/08-library-dark-402x874.png` |
| 锁屏 | — | `docs/screenshots/09-lock-402x874.png` |
| 足迹 | `docs/screenshots/07-footprint.png` | — |

---

## 目录结构

```
/
├─ index.html                 # 唯一页面：meta、manifest、启动占位、CSP、外链 css/js
├─ manifest.webmanifest       # standalone、相对 start_url / scope、三枚图标
├─ sw.js                      # Service Worker（预缓存 27 项、更新提示、离线回退）
├─ .nojekyll                  # 关闭 Jekyll
├─ css/
│  ├─ tokens.css              # 设计令牌、浅/深色、6 套阅读主题变量、减少动效
│  ├─ app.css                 # 布局、Tab、书架、表单、Sheet / Dialog / Toast
│  └─ reader.css              # 阅读器、HUD、漫画、目录、锁屏、遮罩
├─ js/
│  ├─ main.js                 # 启动、Tab 路由、导入面板、统计计时、锁屏门禁、SW 更新
│  ├─ db.js                   # IndexedDB 封装（批量事务、级联删除、存储估算）
│  ├─ util.js                 # uid / 哈希 / 防抖 / 自然排序 / 日期 / 颜色 / 高亮
│  ├─ import.js               # 导入调度、嗅探、去重、进度、原子写入
│  ├─ txt.js / epub.js / comic.js   # 三种格式解析（纯逻辑、可单测）
│  ├─ library.js              # 书架、分组、搜索、多选、详情、足迹
│  ├─ reader.js               # 文字分页、定位器、翻页、滚动、目录、书签、HUD
│  ├─ comicview.js            # 漫画页渲染、预读、缩放、双页、日漫方向
│  ├─ settings.js             # 设置读写、外观与阅读主题、样式 / 设置面板
│  ├─ privacy.js              # 应用锁、WebAuthn、私密分组、无痕、遮罩、封面
│  ├─ backup.js               # 导出 / 校验 / 合并恢复 / 待关联
│  ├─ samples.js              # 运行时生成示例 TXT 与示例漫画
│  └─ ui.js                   # Toast、Sheet、ActionSheet、Dialog、Segmented、Switch
├─ vendor/
│  ├─ fflate.module.js        # fflate 0.8.2（官方压缩版包装为 ESM）
│  └─ fflate.LICENSE          # MIT 许可原文
├─ icons/                     # icon.svg + 180 / 192 / 512 / maskable-512 PNG（原创）
├─ tools/
│  ├─ gen-icons.mjs           # 图标生成脚本（开发用）
│  └─ e2e.mjs                 # 无头浏览器端到端冒烟（开发用）
├─ tests/ink.test.mjs         # node --test 单元测试
├─ docs/
│  ├─ 验收记录.md
│  └─ screenshots/
├─ package.json               # 仅放脚本入口（"type":"module"），无依赖
├─ LICENSE                    # MIT
└─ README.md
```

全部资源使用相对路径（`./css/...`、`./js/...`、`./icons/...`），可在 `https://<用户名>.github.io/<仓库>/` 子路径下运行；`sw.js` 不硬编码仓库名。

---

## GitHub Pages 部署检查清单

具体上传命令与验证步骤见另附文档《GitHub 上传与发布流程.md》，此处为线上检查清单：

1. 仓库为 Public；`index.html`、`manifest.webmanifest`、`sw.js`、`.nojekyll` 均在仓库根。
2. Settings → Pages：Source 选 `Deploy from a branch`，分支 `main`，目录 `/ (root)`，保存。
3. 等待 1–2 分钟，访问 `https://jiajiajia112211-spec.github.io/inkleaf/`，确认图标、脚本、SW 无 404（DevTools → Application → Service Workers 显示 activated），Network 中零跨域请求。
4. 手机 Safari 打开该地址 → 添加到主屏幕 → 从主屏启动 → 看到两本示例书；在 App 内导入一本自己的书；开飞行模式重载仍可读。
5. 更新流程：改代码 → 递增 `sw.js` 的 `VERSION` 与缓存名 → 同步 `PRECACHE` 清单与 `APP_VERSION` → 推送 → 手机打开 App 看到「新版本已就绪」→ 点击更新。
6. 再次提醒：Safari 标签页与主屏 App 数据不互通；删除主屏图标会清空本机书库；换仓库名等同于新站点；重要进度请导出备份。

---

## 已知限制（iOS 平台事实，不承诺、不美化）

1. **必须 HTTPS（或 localhost）**：Service Worker 只在安全上下文注册；`file://` 双击打开不能离线运行。
2. **Safari 标签页与主屏幕 App 的数据相互隔离**：iOS 把主屏幕 Web App 视为独立存储分区。在 Safari 里导入的书**不会**出现在桌面 App；首次打开桌面 App 是空书架或自带示例书。请**先添加到主屏幕，再从主屏 App 里导入书**。
3. **删除主屏幕图标会连带清除该 App 的全部本地数据**；更换仓库名 / 域名等于换了数据。重要进度请用「备份与恢复」导出 JSON。
4. **系统可能在存储紧张时回收数据**：首次导入成功后调用 `navigator.storage.persist()`，并在「存储与备份」展示是否已获持久化；仍建议用户留有备份。
5. **无法阻止截屏 / 录屏**；**无法隐藏系统状态栏与底部 Home 横条**（只能适配安全区）；**没有触感反馈 API**；**无法后台下载或后台计时**。隐私模式是界面级与访问控制级保护，不是内容加密。
6. **不能直接浏览 iCloud 云盘目录**：只能通过系统文件选择器 `<input type="file">` 选文件（支持多选）。
7. **面容 / 指纹解锁**：仅当 `PublicKeyCredential` 平台认证器可用、注册成功、且在主屏幕模式下验证通过才显示；任何一步失败都静默降级为数字密码，并在设置项里说明原因。
8. **状态栏文字颜色**：采用 `apple-mobile-web-app-status-bar-style = black-translucent` + `viewport-fit=cover` 全屏铺满；两条 `theme-color`（浅色 / 深色 `prefers-color-scheme`）影响 iOS 15+ 状态栏底色。本实现选择 **`black-translucent`** 方案；若真机浅色主题下状态栏文字对比度不足，降级方案是把该 meta 改为 `default`（页面内容会从状态栏下方开始，不铺满）——已在 About 的「平台限制」中说明，当前未收到真机对比度问题反馈，保留原方案。
9. **主屏幕 App 的存储与 Safari 独立**，因此 Service Worker 更新、数据迁移都只影响当前上下文，属于预期行为。
10. 除上述平台限制外，本应用不提供云同步、不提供账号、不做内容加密；关闭浏览器数据 / 清除网站数据同样会清空书库。

---

## 假设与决策

以下为提示词未完全规定、由实现者按默认值与 iOS 直觉决定并落地的细节：

**视觉与品牌**

1. 品牌主色为墨绿 `#357A6B`（深色 `#4FA08E`），图标为原创圆角绿底纸页 + 书签 + 墨滴，由 `icons/icon.svg` 经 `tools/gen-icons.mjs` 渲染成 180 / 192 / 512 / maskable 四个 PNG。
2. 不打包任何字体文件：「宋体 / 楷体 / 圆体」通过系统 `font-family` 回退（`Songti SC / STSong / SimSun`、`Kaiti SC / STKaiti / KaiTi`、`Yuanti SC / YouYuan`），Android / Windows 上缺字时自动回落到系统字体。
3. 设计令牌集中在 `css/tokens.css`，浅色为纸色 `#F5F3EE`，深色为 `#0F1113`；字号、圆角、触控热区（≥ 44pt）均为变量。
4. 所有浮层（Toast / Sheet / Action Sheet / Confirm / Input）自绘，不使用系统 `alert / confirm / prompt`；层级：锁屏 `190` < Sheet `210` < Dialog `220`。

**示例与导入**

5. 两本示例书在 `js/samples.js` 运行时生成：TXT 带 `书名：/ 作者：` 元信息行与三章正文；漫画用 Canvas 绘制 8 页 800×1200 的雨夜灯与狐狸分镜后以 `fflate.zipSync` 本地打包为 CBZ，走**真实导入管线**入库。仓库不保存任何电子书文件。
6. 首次启动判定为「书库为空且 `kv.samplesSeeded` 未置位」；示例导入失败只 `console.warn`，不阻断启动。
7. 分章标题判定额外排除整行以句末标点结尾或含句号的行（避免「第二章的正文。」被误判为标题）；无标题文本每约 4000 字切块，末章允许更短。
8. ZIP 内存在多份 TXT 时合并为一本书，各文件开头视作章节起点再统一分章。
9. 导入失败 / 取消时不写入任何记录，已写入的单事务整体回滚；已存在的同书按 `format\0title\0size` 去重，跳过后提示「已在书架中」。
10. EPUB 对远程图片不发起请求，直接替换为「外链图片已略」占位；`data:` 图片 ≤ 1MB 保留，超出同样替换为占位；外链 `<a>` 去掉 `href` 只留文字。
11. 漫画页面逐页以 Blob 存入 `pages`（主键 `[bookId, index]`），不把整本 ZIP 留在内存；预读数量取 `S.reader.comic.preload`（1–4，默认 2）。

**阅读器**

12. 文字书定位以逻辑定位器 `{chapter, block, char}` 为准；进度条展示与拖动按章节字数权重估算，跳转后重新分页并以定位器对齐。存储中同时保留 `ratio` 供书架进度条与继续阅读卡使用。
13. 阅读进度、书签、统计与「最近阅读」分三处写入：`books.progress`（防抖 500ms 串行写入 `saveChain`）、`bookmarks`、`kv.stats`。
14. 默认阅读设置：纸白主题、20px 字号、1.8 行高、0.6em 段距、24px 页边距、首行缩进、两端对齐、滑动翻页、左右点击区、显示页眉页脚、亮度 0、漫画适宽、非日漫、预读 2、双页关。全部可在「我的」与阅读器面板中修改并持久化。
15. 四套阅读主题是阅读区专用变量（`[data-rt]`），与应用的浅 / 深色外观相互独立；自定义主题提供 12 个预设色块并校验 `#RRGGBB`。
16. 点击区默认左右（左 1/3 上一页、右 1/3 下一页、中间切换 HUD），顶部 36px 与底部 16px 不响应翻页，防止误触顶栏和进度条。
17. 翻页手势阈值：横向位移达页宽 25% 或速度足够即翻页，否则回弹；HUD 在翻页 / 打开目录后 1.2 秒自动隐藏。
18. 上下滚动模式按章节窗口挂载 DOM（前 1 后 1，最多保留 5 章），既保留跨章连续滚动，又避免长篇小说一次性渲染全部段落。
19. 漫画双页默认关闭，仅当 `landscape && innerWidth > 700 && stageW > 700` 时生效，避免手机竖屏误开；封面与单页插图强制单页。
20. 漫画缩放：双击在 1× 与 2.2× 间切换，双指缩放 1×–4×，放大后单指拖动仅平移、不触发翻页，回到 1× 恢复翻页。

**隐私**

21. 应用锁开启后冷启动流程为：读取设置 → 加载隐私状态 → 挂载锁屏并等待解锁 → 才打开数据库并渲染主界面，避免锁屏之下预加载敏感内容；解锁前不设置 `window.__ink`。
22. 应用锁参数：4 位或 6 位数字；PBKDF2-SHA256 100,000 次 + 16 字节随机盐；`kv` 只存 `salt / hash / iterations / digits`，无明文。错误 5 次冷却 30 秒，冷却状态持久化。
23. 「忘记密码」需要两次确认（第二次需输入「清空」），随后删除数据库并清空 `localStorage / sessionStorage` 重载；不做任何绕过后门。
24. 自动锁定默认「立即」（`immediate`）：从后台回到前台即需验证；可选 1 / 5 / 15 分钟或从不。
25. 私密分组「移入 / 移出」：未设置应用锁时先引导设置密码；解锁态在「全部」中也不显示私密书，仅在「私密」分组展示。
26. 无痕阅读在开启前克隆当前进度与 `finished` 快照，退出或关闭时写回原快照；无痕期间书签按钮禁用、不写统计与最近阅读；隐私模式总开关会同时把无痕阅读设为默认、自动锁定设为立即、隐私封面设为全部、开启应用切换遮罩。
27. 隐私封面：应用锁未开启时「仅私密分组」不产生可见效果；「全部」对所有书生效。遮罩仅覆盖界面，不能在系统截图中隐藏内容。
28. 面容 / 指纹不做强制注册：开关默认关闭，只有用户主动打开且 `isUserVerifyingPlatformAuthenticatorAvailable()` 为真并成功注册才生效；验证失败给出 toast 并允许继续用数字密码。

**数据与备份**

29. 备份版本 `1`，顶层含 `app / version / exportedAt / settings / stats / groups / books`；`books[]` 只含元数据、分组、进度、书签与最近阅读，不含文件、`secret` 书、密码字段。
30. 匹配规则：`format + '\0' + title + '\0' + size`。分组按名称合并（同名复用并生成新 id），书签按 `createdAt + label` 去重且必须带合法定位器，进度按 `updatedAt` 新者胜；未匹配条目不丢弃，存入 `kv.pending`，后续导入同书时由 `applyPendingToBook` 自动套用（进度、书签、分组、最近阅读）。
31. 导出：应用锁开启时需验证当前密码；主屏模式下若 `navigator.canShare({ files })` 为真则调起系统分享面板，否则（以及显式 `{download:true}` 时）使用 `<a download>` 下载。
32. 统计结构 `{ totalSeconds, daily: { 'YYYY-MM-DD': seconds } }`，按本地时区日期归集，单日上限 86400 秒，归一化时丢弃非法日期键与负值。
33. 「校验书库」只清理孤儿记录（`contents / assets / pages / bookmarks` 中指向不存在书籍的条目），不主动删除任何仍被引用的数据，每批 200 条。

**PWA 与交付**

34. Service Worker 版本与缓存名单一来源：`VERSION = 'v1.0.2'`、`CACHE = 'inkleaf-shell-v1.0.2'`；发布新版本时必须同时递增 `sw.js` 的 `VERSION` / `CACHE`、更新 `PRECACHE` 清单与 `settings.js` 的 `APP_VERSION`。
35. SW 安装后不调用 `skipWaiting`，由页面在 `updatefound` / `waiting` 时显示常驻 Toast「新版本已就绪 · 立即更新」，用户点击后向 waiting worker 发送 `SKIP_WAITING`，`controllerchange` 后重载页面。
36. `sw.js` 注册条件为 `https:` 或 `localhost / 127.0.0.1`；其他环境（如局域网 HTTP）不注册也不报错。
37. 非主屏首次访问显示「添加到主屏幕」引导条；点关闭或打开过引导后记录 `localStorage['inkleaf.homeGuideDismissedAt']`，7 天内不再出现；主屏模式始终不出现。
38. 应用内「关于」包含：更新日志、开源许可（fflate MIT + 原创素材声明）、平台限制（第 1.6 节 9 条，全文可读）。
39. 测试脚本、图标生成脚本放在 `tools/`，不参与站点运行，也不进入 `PRECACHE`；`package.json` 只提供 `test` / `preview` 脚本与 `"type": "module"`，不引入任何 npm 依赖。
40. 仓库内所有非截图文件总计约 0.8MB（上限 1.5MB），无密钥、无个人信息、无版权不明样本。
41. 桌面预览的居中手机画框只在 `(min-width: 760px) and (hover: hover) and (pointer: fine)` 下生效；手机横屏宽度 844–932px 属于触屏粗指针，不套画框，`#app` 与漫画舞台直接铺满整屏。阅读器 JS 需要的安全区数值用隐藏探针元素测量普通 `padding: env(...)` 得到，而不是 `getComputedStyle` 读自定义属性（部分 WebKit 版本对 `--st: env(...)` 返回字面量字符串，会让页眉页脚退回 0）。

---

## 隐私说明

- **数据只在你的设备上**：书籍内容、封面、进度、书签、分组、统计、设置与密码哈希全部保存在浏览器 IndexedDB（库名 `inkleaf`）。应用不发送任何网络请求，不加载任何外部脚本、字体、图片或统计组件（CSP `default-src 'self'`）。
- **备份文件由你掌控**：导出的是明文 JSON（设置、进度、书签、分组、统计），**不包含密码哈希、私密分组书籍与书籍文件**；请自行妥善保管。
- **不是内容加密**：应用锁与隐私模式是界面级与访问控制级保护，无法阻止截屏、录屏、越狱设备或浏览器调试工具读取本地数据库；私密分组用于防止他人随手翻看。
- **可彻底清除**：忘记密码流程、或在系统 / 浏览器设置中清除本站点数据，都会删除本机全部书库与记录，且不可恢复。

---

## 开源许可

- 本项目代码以 **MIT License** 发布，见 [`LICENSE`](LICENSE)。
- 第三方代码仅一处：**fflate 0.8.2**（MIT），用于离线解压 ZIP / EPUB 与生成示例 CBZ，许可原文见 [`vendor/fflate.LICENSE`](vendor/fflate.LICENSE)；`vendor/fflate.module.js` 为官方 UMD 压缩版包装成 ES Module，未修改算法。
- 图标（`icons/*`）、示例书（`js/samples.js`）与界面截图（`docs/screenshots/*`）均为原创 / 运行时自生成，无第三方图片、字体文件或音频。

---

## 更新日志

### v1.0.2 — 2026-12-24

- 修复：桌面预览用的居中手机画框（`@media (min-width: 760px)`）与 `#app { max-width: 480px }` 在手机横屏时也生效，导致主屏 App 横屏时书架与漫画被压成居中窄条；现画框仅对宽屏鼠标设备生效，手机竖屏 / 横屏都铺满整屏。
- 修复：阅读器顶部章节名与底部书名 / 页码用 `getComputedStyle` 读取 `--st` / `--sb`，在部分 WebKit 版本上取到的是 `env(...)` 字面量，安全区退化为 0；改为用隐藏探针元素直接测量 `padding: env(safe-area-inset-*)`。
- 移除 `@supports not (padding: env(...))` 的 `--st: 20px; --sb: 0px` 兜底（被误判时会把真机安全区覆盖成 20/0），安全区统一交给 `env(..., 0px)`。
- `manifest.webmanifest` 去掉 `orientation: portrait`，允许横屏；版本号升到 `1.0.2`，缓存名 `inkleaf-shell-v1.0.2`。
- 端到端冒烟新增横屏铺满（书架 / 漫画）、桌面画框保留、CDP 安全区模拟共 6 项（合计 44 项），全部通过。

### v1.0.1 — 2026-12-24

- 修复：首次安装 Service Worker 时 `clients.claim()` 触发 `controllerchange` 导致页面被无条件刷新，可能打断首次访问中的导入或阅读；现仅在用户点击「新版本已就绪 · 立即更新」后才刷新。
- `sw.js` 缓存名改为字面量 `inkleaf-shell-v1.0.1`，`APP_VERSION` 同步为 `1.0.1`，`PRECACHE` 仍为 27 项。
- 端到端冒烟新增「首次安装不意外刷新页面」用例（共 38 项），全部通过。

### v1.0.0 — 2026-12-24

首个完整版本（M1–M4 合并交付）：

- M1：PWA 壳、设计令牌、IndexedDB、TXT 导入 / 解码 / 分章、文字分页与四种翻页方式、进度定位器、Service Worker 预缓存与更新提示。
- M2：EPUB 2/3 解析与净化、内嵌图片、漫画 ZIP / CBZ 阅读（预读 / 缩放 / 双页 / 日漫方向）、样式面板与设置面板、6 套阅读主题、目录与书签。
- M3：书架管理（分组 / 排序 / 搜索 / 网格列表 / 多选 / 长按 / 详情 / 编辑元数据）、继续阅读卡、足迹统计、备份导出与合并恢复、待关联、存储用量 / 持久化 / 校验书库。
- M4：应用锁（PBKDF2、自定义键盘、冷却、忘记密码清空）、WebAuthn 降级、私密分组、无痕阅读、隐私封面、应用切换遮罩、隐私模式总开关、主屏引导、关于与平台限制、图标、示例书、单元测试 18 项、端到端冒烟 37 项（v1.0.1 起 38 项，v1.0.2 起 44 项）、双视口截图与验收记录。

---

## 验收记录

- 详细验收记录：[`docs/验收记录.md`](docs/验收记录.md)
- 截图目录：[`docs/screenshots/`](docs/screenshots/)
