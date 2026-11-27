---
name: git-commit-format
description: >-
  Enforce the repository's Chinese Conventional Commit message format with a bulleted
  summary body. Use this skill whenever creating, amending, or rewriting Git commits
  or drafting Git commit messages in this repository.
---

# Git 提交信息规范

本仓库的所有 Git 提交信息必须严格使用**中文**并遵循以下格式：

```text
<type>(<scope>): <中文简要标题>
- <变更要点 1>
- <变更要点 2>
- <变更要点 3>
```

示例：

```text
feat(community): 新增米游社与森空岛扫码登录功能
- 实现服务端纯 TypeScript 二维码生成、扫码轮询与加密直存
- 新增米游社 Passport App/Web 链路与森空岛数美设备指纹及三步换票流程
- 新增 WebUI 扫码页面、单元测试与浏览器端到端测试
```

## 格式细则

1. **第一行（标题）**：`<type>(<scope>): <中文简要标题>`
   - `type` 仅限：`feat`、`fix`、`refactor`、`docs`、`chore`、`test`、`perf`、`style`、`build`、`ci`。
   - `scope` 使用简短的英文模块或插件标识（如 `core`、`webui`、`community`、`scheduler`、`theme`、`scripts`、`release`、`skills`）。
   - 冒号后保留一个英文半角空格，随后为简明扼要的**中文**变更概述（句末不加句号）。
2. **要点列表（正文）**：紧接标题行逐条列出本次提交的关键变更，每条以 `- ` 开头，使用中文清晰说明具体改动（一般 2–5 条；小改动至少 1 条）。
3. **语言要求**：除代码标识符、协议名、模块/作用域名称外，标题与要点必须全部使用简体中文，禁止整句英文提交信息。

## 提交与校验步骤

1. 先查看暂存变更，确认提交粒度清晰且不包含无关文件：
   `git diff --cached --stat`
2. 按上述格式编写提交信息（可通过 `git commit -F <file>` 或多行 `-m` 传入，确保换行与 `- ` 列表完整保留）。
3. 提交后立即校验刚刚生成的提交信息格式：
   `git log -1 --format=%B`
   确认首行符合 `<type>(<scope>): <中文标题>`，且后续每条变更均以 `- ` 开头。
