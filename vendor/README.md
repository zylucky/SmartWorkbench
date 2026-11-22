# vendor —— 采纳的开源项目

所有**直接采纳**（fork / 复制代码）的第三方项目放在这里。

## 目录规范

每个被采纳的项目必须包含：

```
vendor/<项目名>/
├─ <原项目文件…>        # 保留原 LICENSE、NOTICE、README
└─ UPSTREAM.md          # 必填，记录来源
```

### UPSTREAM.md 模板

```markdown
# UPSTREAM

- 来源仓库：https://github.com/<owner>/<repo>
- 采纳 commit：<sha>
- 采纳日期：2026-11-18
- Star（采纳时）：<数量>
- 许可：<SPDX 标识>
- 采纳原因：<为什么用它，替代方案是什么>
- 本地改动：<改了哪些文件，改动原因>
- 同步策略：<是否需要定期 rebase 上游 / 已停止跟进>
```

## 已采纳项目

| 项目 | 目录 | 许可 | 采纳内容 |
|---|---|---|---|
| vue-vben-admin | `vendor/vue-vben-admin` | MIT | 后台底座，待克隆 |
| redfox-community | `vendor/redfox-community` | 无（脚本） | 热点追踪 skill 脚本 |
| Duix-Avatar | `vendor/Duix-Avatar` | 自定义 | 数字人引擎（Docker 部署为主） |

## 许可红线

| 级别 | 项目 | 处理 |
|---|---|---|
| 🟢 MIT / Apache-2.0 | vue-vben-admin、MoneyPrinterTurbo、LiveTalking、LatentSync、GPT-SoVITS、FunASR、AutoClip、FunClip、social-auto-upload、res-downloader、LivePortrait、Pixelle-Video、rea-video、OpenCreator、AIGCPanel | 可自由商用，可闭源集成 |
| 🟡 GPL-3.0 | TrendRadar | **独立进程 + HTTP 调用**，不链接进我们的代码 |
| 🟡 自定义非商用 | MediaCrawler、Beav | 仅内部自用 / 仅参考交互不抄代码 |
| 🔴 AGPL-3.0 | OpenMontage、insprira | **只读架构文档，不复制任何代码** |
| ⚪ 付费 | 红狐 API、MuseTalk 权重 | 通过 Provider 封装，可切换 |

**CI 检查**：`scripts/check-license.mjs` 扫描 `vendor/` 与 `apps/`，发现 GPL/AGPL 代码被 import 进 `apps/` 时报错。
