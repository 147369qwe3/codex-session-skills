# Codex Session Skills

三个中文 Codex 技能，分别处理换会话前的交接、新会话里的核对，以及给使用者看的完成汇报。可以单独安装。

| 什么时候用 | 技能 | 你会得到什么 |
| --- | --- | --- |
| 工作还没做完，准备换会话 | [`$a-close`](skills/a-close/SKILL.md) | 项目根目录的 `HANDOFF.md`，记录进度、失败尝试、关键决策和下一步 |
| 新会话要接手上次的工作 | [`$a-resume`](skills/a-resume/SKILL.md) | 最多 10 行速览，指出与现状不符的地方，等你确认后再开工 |
| 想知道交付了什么、怎么用 | [`$a-report`](skills/a-report/SKILL.md) | 三段完成汇报，直接发在对话里，不改文件 |

## 试一次交接

假设你在修复 CSV 导出，已经解决中文乱码，但还没验证空表。换会话前，在原会话里说：

```text
$a-close 重点记下中文乱码的原因，以及空表还没有验证。
```

在同一个项目开一个新会话，输入：

```text
$a-resume
```

核对分支、文件和剩余工作后，再告诉 Codex 是否继续。也可以指定已有交接文件，例如 `$a-resume docs/HANDOFF.md`。如果没有 Git 或旧记录缺少提交号，速览会说明哪些信息无法比对。

做完后，在执行任务的会话里输入：

```text
$a-report 重点告诉我从哪里导出，以及怎么判断导出成功。
```

也可以直接说「交接一下」「读 HANDOFF.md，先跟我核对现状」「给我一份完成汇报」。想明确指定某个技能时，用上面的 `$` 名称。

## 安装

把下面这段发给装有 `skill-installer` 的 Codex：

```text
请用 $skill-installer 从 https://github.com/147369qwe3/codex-session-skills 安装
skills/a-close、skills/a-resume 和 skills/a-report 三个技能。
```

也可以下载仓库或用 Git 克隆：

```sh
git clone https://github.com/147369qwe3/codex-session-skills.git
```

将 [skills](skills) 下需要的文件夹整体复制到 `~/.codex/skills/`。Windows 默认目录是 `%USERPROFILE%\.codex\skills\`。如果设置了 `CODEX_HOME`，就使用该目录下的 `skills`。保留 `a-close/scripts/`，不要只复制 Markdown 文件。已有同名技能时，先备份自己的修改。安装后重启 Codex，在技能列表中查找 A Close、A Resume 和 A Report。

## 文件与隐私

- `a-close` 会更新项目根目录的 `HANDOFF.md`。如果只想本地保留，可把 `/HANDOFF.md` 加入项目的 `.git/info/exclude`，已被 Git 跟踪的文件仍需另行处理。
- `a-close` 的可选[扫描脚本](skills/a-close/scripts/handoff-scan.mjs)只用 Node.js 内置模块，建议使用 Node.js 22 或更新版本，无需安装 npm 依赖。它只在本机读取指定会话的 Codex JSONL 日志，不联网、不写文件。找不到唯一日志、工作目录不匹配或未安装 Node.js 时，仍可依据可见对话交接。
- 脚本读取 `CODEX_THREAD_ID` 或 `CODEX_SESSION_ID` 并校验日志标头。`--session <id>` 可显式指定会话。`--budget 9000` 限制文本输出长度，最小值为 128。`--json` 输出结构化线索，不受文本预算限制。
- 扫描结果可能含对话片段、路径和报错信息。常见凭据会被遮盖，无法保证识别所有敏感内容。分享前请检查交接文件，避免直接发布扫描结果或原始日志。
- `a-resume` 只比较 Git 状态及最多三个关键文件的元数据，不验证代码是否正确。`a-report` 仅依据当前会话，不能替代测试。

## 开发与验证

在仓库根目录运行以下命令。测试用临时目录模拟会话，无需提供真实日志。

```sh
node --test tests/handoff-scan.test.mjs
```

扫描器沿用了原版 DSH handoff-general 的交接取证思路，针对 Codex 会话日志重新实现。
