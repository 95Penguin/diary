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
  <a href="#功能一览">功能一览</a> ·
  <a href="#数据与备份">数据与备份</a> ·
  <a href="#本地开发">本地开发</a> ·
  <a href="#项目文档">项目文档</a> ·
  <a href="docs/releases/v1.0.13.md">更新日志</a>
</p>

---

还记得上次旅行时，在哪家小店吃过那碗面吗？在拾时里，你可以搜一个词，在地图上点开一个地点，或者从年度足迹里翻到那一天。下次再去，还可以在原来的日记下接着写。

拾时主要面向 Android 手机。**无需注册，日记默认保存在本机。** 打开[最新发布页](https://github.com/95Penguin/diary/releases/latest)，在 Assets 中下载适合 ARM64 手机的 `.apk` 文件即可安装。

## 功能一览

| 想做什么 | 在拾时里 |
| --- | --- |
| 记下一刻 | 长按「＋」快速记录，也可以用模板写日记，附上图片、视频、心情、天气、地点和标签。 |
| 接着写 | 从草稿箱继续编辑，给旧日记补一条后续，或从编辑历史查看原文。 |
| 找到旧事 | 通过时间轴、日历和收藏翻阅记录，也可以组合筛选日期、标签、心情和媒体，搜索正文与后续。 |
| 关联记录 | 在日记详情的「···」里关联另一篇日记，以后可从两边互相打开。也可以按当天、同地点、同标签或往年同日查找。 |
| 重温往日 | 在「拾起一刻」随机翻一篇日记，从近况回顾或年度足迹热力图打开当天的记录。 |
| 周总结与月总结 | 点选一周的柱状图或月历里的日期，重读当天的日记和后续。还可以按标签、地点、心情查找记录，回看这段时间的睡眠。 |
| 年度回顾 | 从「时光总结」或「拾起一刻」的年度足迹进入。按月翻看日记，找出连续记录最久的日子，看看这一年常去的地方和常写的话题。 |
| 足迹地图 | 按时间、名称、收藏和分类找地点，在地图与列表之间切换，重读某个位置的日记。没有坐标的日记可以在列表里逐条定位或核对后批量补点。 |
| 时光像素 | 按地点或人生阶段查看天数和占比，点分类高亮对应日期。点月份展开日历，既能只改一天，也能编辑整段。 |
| 时间分布 | 在周总结、月总结和年度回顾里查看凌晨、上午、下午和晚上的日记条数，也可以打开同一时段的足迹地图和时光像素。 |
| 日期详情 | 从日历、日记日期或时光像素进入，查看当天的日记、后续、像素备注和当晚入睡时间。点后续可回到原文对应位置。 |
| 留给未来 | 用时间胶囊给未来的自己写信，或把一段回忆做成分享卡片。 |
| 记录睡眠 | 记下入睡时间，按月补记和修改，查看近 7 晚、近 30 晚的平均时间、月度和年度趋势，按缺失日期补记。 |
| 整理与保护 | 按月浏览媒体，批量整理标签和地点，从回收站恢复记录。可开启应用锁，调整主题、字体和行距。 |

## 数据与备份

**换机或卸载前，先把一份检查通过的 ZIP 保存到手机之外。** 地图会使用外部地图服务。配置 WebDAV 后，备份会上传到你指定的服务器。

1. 在「我的 → 备份与导出」选择是否开启「包含草稿箱」和「ZIP 密码保护」，两项默认关闭。
2. 导出完整 ZIP，用「检查一个 ZIP 备份」核对文件。也可以设置固定目录自动备份或 WebDAV 备份。
3. 在新设备上选择「从 ZIP 或 JSON 恢复」，导入这份 ZIP。确认记录、图片和视频都能打开，再清理旧设备。

<details>
<summary>哪些内容会随备份迁移？密码保护的范围有多大？</summary>

- 手动关联和解除状态随备份迁移。含这些信息的备份需要拾时 v1.0.14 或更新版本恢复。
- 开启草稿备份后，已保存的日记草稿及原始媒体可随 ZIP 迁移。合并时，同一份草稿保留本机内容。未发送的后续和编辑旧日记时的暂存内容只留在本机。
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
