# UPSTREAM

- 来源仓库：https://github.com/redfox-data/redfox-community
- 采纳 commit：0750a5e651cae9f506592abffea2efacaf2a5bfd（`rf2.json` 为该 commit 的文件树快照）
- 采纳日期：2026-11-18
- 许可：无标准 SPDX 许可（脚本作者未附 LICENSE，**不可商用**）
- 采纳原因：红狐 API 的接口路径、请求体字段、赛道词表没有公开文档，
  只在社区脚本里能确认。这是溯源与核对接口契约的**只读参考**。
- 本地改动：**无**。原样保留，未修改一行代码。
- 同步策略：红狐接口变更时重新核对本目录脚本即可，不做 rebase。

## 文件说明

| 文件 | 作用 | 我们怎么用 |
|---|---|---|
| `dy-hot.py` | 抖音每日热榜查询脚本 | **只读参考**。从中确认 `POST /story/api/dy/search/likesRank` 的路径、`type`/`startTime`/`endTime` 参数形态，以及「返回数组没有排名字段、排名即数组顺序」这一关键事实 |
| `sph-ai.py` | 视频号 AI 作品聚合脚本 | **只读参考**。从中确认视频号作品字段命名（`description`/`nickname`/`favCount`/`forwardCount`），以及 `topic` 是 JSON 字符串需解析 |
| `rf2.json` | 社区仓库文件树快照 | 溯源用，确认上述脚本在社区中的原始位置与所属目录 |

## 许可注意

这三个文件**不参与构建、不被 `apps/` 引用、不打包分发**，只作为接口契约的阅读材料。
如需对外分发本仓库，需先删除本目录或取得上游授权。

平台侧的正式实现在 `apps/api/src/modules/hotspot/`：
- `redfox.provider.ts` —— Provider 封装
- `redfox-normalize.ts` —— 上游字段归一化（`favCount`→`collectCount` 等）

## 相关规范

见 `vendor/README.md` 的目录规范与许可红线。
