---
name: agent-home-colleague
description: 创建与管理 CodeBuddy Agent Home 分身（持久化 teammate）时使用；默认把 workspaces 下的同名文件夹设为 homeCwd，适用于单个分身、批量创建及组团
---

# Agent Home 分身创建器

## Overview

本技能用于通过 Agent Home 工具创建持久化分身（colleague / teammate），并为每个分身分配一个独立的工作目录，避免多个分身共享同一 cwd 造成文件互相覆盖。

核心约定：分身 `name` 为 `X` 时，默认 `homeCwd` 为 `<工作区根目录>/X`（即 workspaces 下与分身同名的文件夹）。所有路径均在运行环境动态解析，不得写死本机绝对路径或个人 ID，以便公开发布与跨机器复用。

## 核心约定

### 1. 工作区根目录解析顺序

按以下优先级确定 `<工作区根目录>`：

1. 用户显式指定的目录；
2. 环境变量 `CODEBUDDY_WORKSPACE`；
3. 当前会话的工作目录（工具执行时的 cwd）；
4. `~/.codebuddy/agent-home/directory.json` 中默认 Agent（与 `defaultAgentId` 相同）的 `homeCwd`。

如从子目录执行，需显式传入 `--workspace` 指向真正的工作区根目录，避免把目录建在子目录里。`~` 与相对路径须展开为绝对路径后再写入 `homeCwd`。

### 2. 分身名称与目录规则

- 目录名与分身 `name` 完全一致（同名文件夹）。
- 名称校验：非空、首尾无空白、不含 `/`、`\`、空字节、控制字符，不等于 `.` 或 `..`，不含 `..`，长度不超过 64 个字符。
- 推荐使用小写字母、数字和连字符的 hyphen-case 名称（如 `my-agent`、`data-sync`），便于命令行与脚本使用。
- 名称必须在现有分身中唯一；同名分身或同名目录已存在时先与用户确认是复用还是换名，不得静默覆盖。

### 3. 必须显式传入 homeCwd

`CreateColleague` 在未传 `homeCwd` 时会回退到用户主目录，而不是工作区。创建分身时**始终显式传入** `homeCwd`，并预先创建该目录，确保分身首次启动时目录已存在。

## 工作流

### 步骤 1：盘点现有分身

调用 `ListColleagues`，获取已有分身的名称与 ID，检查重名和渠道现状。工具参数一律使用 ID，不使用显示名。

### 步骤 2：解析并准备同名工作目录

对每个待创建的分身，运行脚本计算并校验 `homeCwd`：

```bash
python3 "${CODEBUDDY_SKILL_DIR}/scripts/resolve_home_cwd.py" <name> --workspace <工作区根目录> --create
```

脚本输出 JSON，包含 `name`、`homeCwd`、`created`、`existed` 等字段；加 `--dry-run` 可只计算不创建目录。批量创建时先全部 `--dry-run` 校验名称与冲突，再统一 `--create`。

### 步骤 3：创建分身

调用 `CreateColleague`，必须传入 `name`、`homeCwd` 与用户确认的 `permissionMode`，并按需要补充 `title`、`description`、`engine`、`model`、`capabilityProfile`：

- `name`：步骤 2 校验通过的名称；
- `homeCwd`：步骤 2 返回的绝对路径；
- `title` / `description`：简述分身职责，便于后续识别与协作；
- `engine`、`model`：省略则跟随默认配置；
- `permissionMode`：**必须询问用户**，没有默认值，不得省略或以 `fullAccess` 代替；创建前先让用户选择权限模式，再显式传入用户确认的值（批量创建时若用户未逐一分身指定，需逐一确认或明确选择同一模式）。按界面文案询问，仅提供以下 4 项：
  - **跟随默认设置**：不覆盖权限模式，使用当前配置的默认权限；
  - **每次询问**：对应 `default`，每次需要权限时询问；
  - **自动**：对应 `auto`，由 AI 审查员自动审批；
  - **完全访问**：对应 `fullAccess`，跳过所有权限检查，包括危险命令（高危）。

界面不提供 `acceptEdits`、`plan`、`dontAsk`、`bypassPermissions` 选项，不要主动列为可选项；仅当用户明确指定 `bypassPermissions`（即界面中的「跳过权限确认」，跳过全部确认，高危）时，才按用户指定值传入；
- `capabilityProfile`：需要限制权限时才传 `member`、`reviewer` 或 `dispatcher`，省略为不限制。

创建单个分身后无需额外刷新：目录信息从磁盘实时读取；如用户手动改过 `directory.json`，调用一次 `ListColleagues` 即可重新加载，运行中的分身需重启才会切换 cwd。

### 步骤 4：验证

再次调用 `ListColleagues` 确认分身存在，并运行只读审计脚本核对目录与磁盘状态：

```bash
python3 "${CODEBUDDY_SKILL_DIR}/scripts/inspect_directory.py" --json
```

确认每个新分身的 `homeCwd` 指向预期同名目录且目录存在。

### 步骤 5：按需组团

用户要求多个分身协作时：

1. 用 `CreateChannel` 建群，`memberAgentIds` 至少 2 人且传 ID；
2. 指定一名**持久化分身**为 `leadAgentId`（默认 Agent 不能担任 lead）；
3. 通过 `ChannelTasks` 在群任务板上分派工作，给每个任务独立的文件范围，避免多个分身改同一文件；
4. 不要用内置 Task 列表代替群任务板。

### 步骤 6：维护与清理

- 修改配置：`ManageColleague`（`rename`、`pause`、`resume`、`restart`、`retire`、`transfer_jobs`、`set_capability_profile`）。`rename` 不会自动迁移 `homeCwd`，需要时按新名称重建目录并同步配置。
- 删除分身：`DeleteColleague` 传分身 ID。
- 手动修改 `~/.codebuddy/agent-home/directory.json` 仅作兜底手段，优先使用工具；文件格式为 JSON，版本字段 `version: 1`，`agents` 数组中每项含 `id`、`name`、`homeCwd`，损坏文件会被系统隔离，改完需调用 `ListColleagues` 刷新。

## 参考示例

命名映射规则：分身名 `X` 对应 workspaces 下的同名文件夹。

| 分身名 | 默认 homeCwd |
| --- | --- |
| `<分身名>` | `<工作区根目录>/<分身名>` |

单个创建示例（假设工作区根目录为当前目录）：

```bash
python3 "${CODEBUDDY_SKILL_DIR}/scripts/resolve_home_cwd.py" <分身名> --create
```

批量创建示例（示例名称可替换为任意符合规则的分身名）：

```bash
for name in agent-a agent-b agent-c; do
  python3 "${CODEBUDDY_SKILL_DIR}/scripts/resolve_home_cwd.py" "$name" --create
done
```

然后对每个名称调用 `CreateColleague`，传入对应 `homeCwd`。以上名称、路径仅为占位示例，实际使用时按当前环境动态解析。

## 常见问题

- **创建后分身仍在主目录运行**：检查调用 `CreateColleague` 时是否漏传 `homeCwd`；手动修改 `directory.json` 后需重启分身会话才会生效。
- **目录不存在导致启动回退**：`runInAssignedAgentHome` 在目录不存在时会回退到项目目录，务必先 `--create`。
- **重名冲突**：`ListColleagues` 与 `scripts/inspect_directory.py` 双重确认，避免创建重复分身或复用他人目录。
- **跨平台路径**：脚本使用 `pathlib` 生成路径，Windows 下同样适用；写入 `homeCwd` 用绝对路径。

## Resources

### scripts/

- `resolve_home_cwd.py`：校验分身名、按规则解析 `<工作区根目录>/<name>`、可选创建目录并输出 JSON。
- `inspect_directory.py`：只读检查 Agent Home 目录中的分身、其 `homeCwd` 与目录是否存在。

### references/

- `agent_home_guide.md`：Agent Home 工具语义、目录文件格式、群聊与任务板规则、故障排查的详细说明。
