# 版本与数据库发布规则

## 当前基线

- 用户可见版本：`1.0.14`
- Android `versionCode`：`17`
- iOS `buildNumber`：`15`
- SQLite schema：`23`
- SQLite 正式基线：`13`

`app.json` 是应用版本的源文件，`package.json` 的 `version` 必须与其一致。
运行 `npm run version:check` 可检查版本配置与数据库版本是否有效。

`1.0.5` 已于 2026 年 8 月 1 日构建；时光像素、批量管理优化及相关稳定性改进归入 `1.0.10`。`1.0.11` 增加睡眠记录、按月历史、睡眠历史备份与恢复。`1.0.12` 整理首页入口、功能侧栏和「我的」页面层级，并微调睡眠与回忆页面的显示。`1.0.13` 改进备份确认、快照管理、应用锁和日历跨天行为，支持组合搜索、按地点和心情拾取回忆、从近况及热力图查看日记。支持选择备份草稿和为新 ZIP 设置密码。

`1.0.14` 增强睡眠月度与年度统计，支持检查未记录日期和按夜补记。睡眠数据结构保持不变。新增双向关联记录，详情页可按当天、地点、标签和往年同日查找相关日记。年度回顾支持按月回看、查看连续记录与去年同期对比、从年度足迹和排行查找日记，并可导出 Markdown 统计摘要。

本次 Android 修复版沿用 `1.0.14`，构建号从 16 升至 17，修复发送后续时的闪退、草稿恢复和备份合并等问题。数据库版本保持 23。

备份清单版本独立于 App 与数据库。读取端支持 v1 至 v18。没有手动关联或解除标记时，默认导出 v16，选择包含草稿箱时导出 v17。存在关联或解除标记时导出 v18，是否包含草稿仍由用户选择。合并时每对关联按更新时间取新值，时间相同优先解除。v1.0.13 无法读取 v18 备份。含草稿或密码保护的 ZIP 请使用支持这些功能的版本恢复。ZIP 密码与 WebDAV 登录密码分别存放，不随备份迁移。

## 数据库规则

schema 1–12 是开发期间的临时结构，已停止提供逐级迁移。schema 13 是第一版正式基线：

- 新安装直接创建当前完整 schema。
- schema 13–22 通过顺序迁移升级到 schema 23，现有记录表不会重建。
- schema 1–12 会停止启动迁移并提示先用旧开发版导出 ZIP，再在当前版本恢复。
- schema 14 增加查询索引，schema 15 增加时间胶囊主体表，schema 16 增加提醒设置和胶囊回应，schema 17 增加胶囊媒体，schema 18 增加媒体拍摄时间、格式和原始文件名元数据，schema 19 重建全文搜索索引，schema 20 增加时光像素数据表，schema 21 增加时光像素区间设置，schema 22 增加睡眠记录与删除标记，schema 23 增加手动关联表与反向查询索引。
- 每次新增 schema 必须提供升级测试、失败回滚测试和备份恢复测试。

不要为了让旧开发数据库“看起来可用”而猜测字段或降级 `PRAGMA user_version`。

## 应用版本规则

- 修复错误但不改变数据库结构：增加 patch，例如 `1.0.0 -> 1.0.1`。
- 新增兼容功能：增加 minor，例如 `1.0.0 -> 1.1.0`。
- 不兼容的产品或数据变化：增加 major。
- 每次准备 Android 安装包或商店包时，增加 `android.versionCode`。
- iOS 构建时同步增加 `ios.buildNumber`。
- `versionCode` 和 `buildNumber` 只增不减，也不能重复用于商店构建。

## EAS 构建

第一次使用前登录并关联项目：

```bash
npx eas-cli login
npx eas-cli init
```

开发构建（APK，需要 Metro，包含开发工具）：

```bash
npm run build:android:development
```

预览构建（APK，可直接安装，不需要 Metro）：

```bash
npm run build:android:preview
```

正式构建（AAB，用于 Google Play）：

```bash
npm run build:android:production
```

当前采用本地版本源，因此构建前必须提交 `app.json` 中的版本变化。这样 Git 提交、
APK/AAB 和数据库版本可以直接对应，不依赖 EAS 远程自增状态。

## 发布前检查

```bash
npm run version:check
npm run test:data
npx tsc --noEmit
npm run lint
```

正式发布前还应在真机执行一次 ZIP 导出、恢复、图片显示、视频封面和视频播放验收。
