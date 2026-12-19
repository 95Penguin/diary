<p align="center">
  <img src="docs/shishi-banner.svg" width="880" alt="ShiShi · 把日子慢慢收好。">
</p>

<h1 align="center">拾时</h1>

<p align="center">
  <strong>一本保存在手机里的日记。随手记下今天，过些日子再回来，给故事添一条后续。</strong>
</p>

<p align="center">
  <a href="https://github.com/95Penguin/diary/releases/latest"><img alt="Android ARM64" src="https://img.shields.io/badge/Android-ARM64-426C5A?logo=android&amp;logoColor=white"></a>
  <a href="package.json"><img alt="Expo SDK 57" src="https://img.shields.io/badge/Expo-SDK%2057-356A83?logo=expo&amp;logoColor=white"></a>
  <a href="#数据与备份"><img alt="SQLite · Local First" src="https://img.shields.io/badge/SQLite-Local%20First-477C70?logo=sqlite&amp;logoColor=white"></a>
  <a href="#数据与备份"><img alt="Backup · ZIP / WebDAV" src="https://img.shields.io/badge/Backup-ZIP%20%2F%20WebDAV-95703F"></a>
</p>

<p align="center">
  <a href="https://github.com/95Penguin/diary/releases/latest"><strong>下载 APK</strong></a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#功能一览">功能一览</a> ·
  <a href="#数据与备份">数据与备份</a> ·
  <a href="#本地开发">本地开发</a> ·
  <a href="#项目文档">项目文档</a> ·
  <a href="https://github.com/95Penguin/diary/releases">更新日志</a>
</p>

---

拾时是一款 Android 日记应用。**无需注册，日记默认保存在本机。** 你可以用文字、照片和视频记下生活，按日期或地点翻阅，也可以回到一篇旧日记，写下后来发生的事。

当前源码为 **v1.0.14**。安装请前往[最新发布页](https://github.com/95Penguin/diary/releases/latest)，在 Assets 中下载适合 ARM64 手机的 `.apk` 文件。下方预览和操作说明以源码版本为准。

## 界面预览

还记得运河边那家书店吗？从「关联记录」能翻到开业前的期待，在「足迹地图」里能看到有多少天去过那里。点开「年度回顾」里的九月，还能读到当时收藏的那篇日记。

<p align="center">
  <a href="docs/screenshots/related.png"><img src="docs/screenshots/related.png" width="31%" alt="关联记录，按地点、标签或往年同日查找相关日记"></a>
  <a href="docs/screenshots/places.png"><img src="docs/screenshots/places.png" width="31%" alt="足迹地图的地点列表，显示到访天数和日记条数"></a>
  <a href="docs/screenshots/year.png"><img src="docs/screenshots/year.png" width="31%" alt="年度回顾，按月查看记录和收藏"></a>
</p>
<p align="center"><sub>关联记录　·　足迹地图　·　年度回顾<br>预览使用模拟数据，点击图片可查看大图。</sub></p>

### 从时光像素回到某一天

切到「天」视图，每一格代表一天。按地点或人生阶段给日子标上颜色，点开日期，就能一起看到当天的日记、后续、备注和当晚的入睡时间。点一条后续，还能直接回到原文中接着读。

<p align="center">
  <a href="docs/screenshots/pixels-day.png"><img src="docs/screenshots/pixels-day.png" width="620" alt="左侧是按地点着色的时光像素，右侧是 9 月 23 日的日期详情"></a>
</p>

## 功能一览

| 想做什么 | 在拾时里 |
| --- | --- |
| 随手记 | 长按「＋」快速记录，或用模板写日记。可以附上图片、视频、心情、天气、地点和标签。 |
| 接着写 | 从草稿箱继续编辑，查看修改历史，或给旧日记补一条后续。想把两篇日记连起来，点「··· → 关联记录」，关联后可从两边互相打开。 |
| 找回旧事 | 在时间轴、日历和收藏里翻阅，或搜索正文和后续，按日期、标签、心情、媒体筛选。也可以在「拾起一刻」随机重读一篇。 |
| 回顾一段时间 | 在「时光总结」看周总结、月总结和年度回顾。按时段查看日记分布，或跳到同一时期的足迹地图和时光像素。 |
| 整理足迹 | 在地图和列表之间切换，按名称、时间、收藏或分类找地点。缺少坐标时，可以逐条定位或核对后批量补点。 |
| 记录睡眠 | 一键记下入睡时间，按月补记漏掉的夜晚，查看近 7 晚、近 30 晚的平均入睡时间和月度、年度趋势。 |
| 留给未来 | 用时间胶囊给未来的自己写信，或把一段回忆做成分享卡片。 |
| 管理日记 | 按月浏览媒体，批量整理标签和地点，从回收站恢复记录。可开启应用锁，调整主题、字体和行距。 |

## 数据与备份

**换机或卸载前，先把一份检查通过的 ZIP 保存到手机之外。** 地图会使用外部地图服务。使用 WebDAV 备份时，文件会上传到你指定的服务器。

1. 在「我的 → 备份与导出」选择是否开启「包含草稿箱」和「ZIP 密码保护」，两项默认关闭。
2. 点「选择文件夹并备份」，在系统文件选择器中指定保存位置。这次选择不会更改固定目录，也不会清理旧备份。
3. 点「检查一个 ZIP 备份」，选中刚保存的文件。使用「分享 ZIP」时，先在接收应用里确认文件已保存，再做检查。
4. 在新设备上选择「从 ZIP 或 JSON 恢复」，导入这份 ZIP。确认记录、图片和视频都能打开，再清理旧设备。

想定期备份，可以在「更多备份选项」设置固定目录，再开启「每日自动备份」。拾时会在打开应用时检查是否需要备份，自动保留最近 5 份。

<details>
<summary>哪些内容会随备份迁移？密码保护的范围有多大？</summary>

- 手动关联和解除状态随备份迁移。含这些信息的备份需要拾时 v1.0.14 或更新版本恢复。
- 开启草稿备份后，已保存的日记草稿及原始媒体可随 ZIP 迁移。合并时，同一份草稿保留本机内容。未发送的后续（含图片和视频）和编辑旧日记时的暂存内容只留在本机。
- 时间胶囊可在本机暂存一封未封存的信，点「继续写」即可恢复。信件草稿、草稿附件和未发送的回应不会随备份迁移。已封存的信件、附件和已发送的回应会随 ZIP 迁移。
- 这两项设置适用于之后新建的分享、目录、WebDAV 备份和完整恢复快照。已有文件保持原样。
- Android 和 iOS 可为新 ZIP 设置密码。请单独保存密码，忘记后无法找回。换机恢复时需要原密码，之后如需创建加密备份，请在新设备上重新开启。
- ZIP 密码保护文件内容，文件名仍然可见。本机数据库、睡眠校正 JSON 快照及可阅读导出不在保护范围内。
- 年度回顾可以单独导出 Markdown 摘要。文件只含统计数字和代表日期，分享前请确认这些日期是否适合公开。

</details>

## 本地开发

建议使用 Node.js 24 和 npm。在仓库根目录安装依赖，启动开发服务器。

```bash
npm ci
npm start
```

运行 Android 原生工程需要本机已配置 Android 开发环境。使用 `npm run android` 构建并启动应用。地图、通知、应用锁及部分媒体功能需要在原生构建中验证。

### 检查与构建

```bash
npm run version:check
npx tsc --noEmit
npm run lint
npm run test:data
```

使用 EAS 构建前，请在对应环境配置 `AMAP_ANDROID_API_KEY`，不要把密钥提交到仓库。个人版使用 `preview` 环境。

构建 ARM64 手机使用的 APK，运行以下命令。

```bash
npm run build:android:personal
```

如需兼容更多 Android 架构，使用 `npm run build:android:preview`。发布到 Google Play 的 AAB 使用 `npm run build:android:production`。

构建配置见 [eas.json](eas.json)。发布前按[真机检查清单](docs/prebuild-device-checklist.md)验证安装、数据恢复和原生功能。

## 项目文档

[产品需求](docs/PRD.md) · [页面规范](docs/ui-guidelines.md) · [版本与数据库](docs/versioning.md) · [后续计划](docs/roadmap.md) · [历次发布](https://github.com/95Penguin/diary/releases)
