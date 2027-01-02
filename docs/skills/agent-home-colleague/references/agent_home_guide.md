# Agent Home 参考手册

本文件提供 Agent Home 分身管理的细节说明，仅在需要排查异常或理解底层行为时读取。

## 持久化分身与目录文件

Agent Home 通过 `~/.codebuddy/agent-home/directory.json` 保存分身档案（其中 `~` 为 CodeBuddy 的 home 目录，不同安装可能不同）。典型结构：

```json
{
  "version": 1,
  "defaultAgentId": "...",
  "agents": [
    {
      "id": "...",
      "name": "example-agent",
      "homeCwd": "/abs/path/to/workspaces/example-agent",
      "visibility": "visible",
      "permissionMode": "acceptEdits",
      "engine": "cli"
    }
  ],
  "jobAssignments": {},
  "groups": [],
  "channels": [],
  "sections": [],
  "sessionAssignments": {}
}
```

要点：

- `homeCwd` 应为绝对路径；启动时若目录不存在，会回退到项目工作目录，导致分身文件写到共享目录。
- `directory.json` 每次读取均从磁盘加载，不依赖长期内存缓存；手动修改后调用 `ListColleagues` 即会重新读取。
- 版本字段 `version` 必须为 `1`，JSON 损坏或结构不合法的文件会被系统隔离为 `.corrupt` 备份，因此尽量不要手工编辑。
- 正在运行的会话不会因 `homeCwd` 变更而自动切换目录，需要重启对应分身。

## 工具语义速查

| 工具 | 用途 | 注意事项 |
| --- | --- | --- |
| `ListColleagues` | 列出持久化分身与频道，含 ID | 所有后续工具都用 ID 而非显示名 |
| `CreateColleague` | 创建持久化分身 | 省略 `homeCwd` 会回退到用户主目录；`permissionMode` 创建前必须按界面文案询问用户并显式传入：跟随默认设置（不覆盖）、每次询问（`default`）、自动（`auto`）、完全访问（`fullAccess`，高危）。界面不提供 `bypassPermissions`，仅当用户明确指定「跳过权限确认」时传入 |
| `ManageColleague` | `rename`、`pause`、`resume`、`restart`、`retire`、`delete`、`transfer_jobs`、`set_capability_profile` | `rename` 不迁移 `homeCwd` |
| `DeleteColleague` | 删除分身档案与无工作树的侧边栏会话 | 按 ID 删除 |
| `CreateChannel` | 建群或邀请成员 | 至少 2 名成员；`leadAgentId` 必须为持久化分身，默认 Agent 不能担任 lead |
| `ChannelTasks` | 群任务板与工作流协调 | 团队工作用任务板，不用内置 Task 列表 |
| `SendMessage` / `MessageColleague` | 与分身直接通信 | 状态与文件路径走私信，不刷屏群聊 |

## 创建前检查清单

1. 已调用 `ListColleagues` 确认无重名。
2. 名称非空、无路径分隔符、无 `..`、长度不超过 64。
3. 工作区根目录已明确（显式参数 > `CODEBUDDY_WORKSPACE` > 当前目录 > 默认 Agent 的 `homeCwd`）。
4. `<工作区根目录>/<name>` 已创建且为目录。
5. `CreateColleague` 显式传入绝对 `homeCwd`。
6. 已询问用户并获得明确的 `permissionMode`，创建时显式传入（无默认值，不得省略）。
7. 创建后通过 `ListColleagues` 与 `inspect_directory.py` 复核。

## 组团协作约定

- 频道人数上限由用户设置决定（通常 2–12 人）。
- 每个分身的 `homeCwd` 独立，任务板上的工作也应划分互不重叠的文件范围；若两个任务必须改同一文件，应串行分派并等待完成事件。
- 分派时给每个任务稳定 `stepId`，用 `dependsOnStepIds` 设置依赖门控。
- 完成 coordinated 结果时使用 `ChannelTasks action=review` 并附 `evidenceRefs`，不要代替成员标记完成。

## 故障排查

- **新分身没有在预期目录启动**：核对 `directory.json` 中该 ID 的 `homeCwd`；若手工改过，重启会话。
- **目录被建在错误层级**：通常是因为从子目录执行脚本，传入 `--workspace` 指向工作区根目录后重新计算。
- **`directory.json` 被隔离**：检查是否出现 `directory.json.<hash>.corrupt` 文件，从备份恢复合法 JSON 后重启服务或使用工具重建。
- **名称含空格或非 ASCII 字符**：命令行需用引号包裹；若无特殊需求，改用小写字母、数字与连字符的 hyphen-case 名称。
