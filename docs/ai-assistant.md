# AI 助手（调用大模型）

MiniKeil-F103 内置一个可选的 AI 编程助手：在 IDE 右侧打开对话面板，调用任意 **OpenAI 兼容** 的 `/chat/completions` 服务（DeepSeek、通义千问、Moonshot、智谱 GLM、OpenAI、本机 Ollama 或自建网关），围绕当前的 STM32F103 工程回答问题、讲解代码、分析构建错误并生成可插入编辑器的 C 代码片段。

- 不需要安装额外依赖；网络请求全部在主进程完成，API Key 不进入渲染层页面，也不会写入工程文件。
- 支持**流式输出**（SSE），可随时“停止”生成。
- 会自动附带当前工程、打开的文件与构建诊断作为上下文（可关闭）。

---

## 1. 打开与配置

1. 打开任意工程后，点击工具栏 **✦ AI 助手**（或菜单「视图 → AI 助手」），右侧出现对话面板。
2. 首次使用点击面板右上角 **⚙**（或菜单「视图 → AI 助手设置…」）打开设置：
   - **服务预设**：选择后自动填入 API 地址与推荐模型，仍可手动修改。
   - **API 地址（Base URL）**：通常以 `/v1` 结尾，程序自动追加 `/chat/completions`；也可直接填完整接口地址。
   - **模型名称**：从下拉建议选择或手动输入。
   - **API Key**：密码框输入；保存后界面只显示掩码（如 `sk-••••3456`），留空表示保持原值，可勾选“清除已保存的 Key”。
   - **生成参数**（可选）：温度 0–2（默认留空由模型决定，写代码建议 0.1–0.4）、最大输出 tokens 16–8192。
3. 点击 **测试连接** 发送一条极短请求（“请只回复两个字母：ok”，上限 16 tokens，超时 20 s），结果显示在按钮下方；确认无误后点击 **保存**。

### 预设一览

| 预设 | 默认 Base URL | 推荐模型（可改） | 说明 |
| --- | --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat`、`deepseek-reasoner` | `deepseek-reasoner` 的思考过程不会展示，只显示最终回答 |
| 通义千问（DashScope 兼容模式） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus`、`qwen-turbo`、`qwen-max`、`qwen2.5-coder-32b-instruct` | 阿里云百炼 |
| Moonshot（Kimi） | `https://api.moonshot.cn/v1` | `moonshot-v1-8k`、`moonshot-v1-32k` | |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash`、`glm-4-plus`、`glm-4-air` | |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini`、`gpt-4o`、`gpt-4.1-mini` | 第三方中转请选“自定义” |
| Ollama（本机模型） | `http://127.0.0.1:11434/v1` | `qwen2.5-coder:7b`、`qwen2.5-coder:1.5b`、`llama3.1:8b` | 地址为本机（localhost / 127.0.0.1）时**无需 API Key**，模型名需与 `ollama list` 一致 |
| 自定义（OpenAI 兼容接口） | （自己填写） | （自己填写） | 支持任何兼容 `/chat/completions` 的服务 |

### 保存位置与安全

- 配置保存在 Electron 用户目录的 `config.json`（Windows 默认 `%APPDATA%\MiniKeil-F103\config.json`）的 `llm` 字段，与工具链路径等全局设置同文件。
- **原始 API Key 只存在于主进程**：`llm:getConfig` 只返回 `hasApiKey` 与掩码 `apiKeyHint`，界面输入框永远显示掩码占位；请求头 `Authorization: Bearer <key>` 在主进程拼装。
- 只要没点击“发送/测试连接”，软件不会发起任何网络请求；不会自动上传工程或对话。

---

## 2. 使用

- **输入**：文本框输入问题，`Enter` 发送，`Shift+Enter` 换行；生成过程中按钮变为“停止”，点击后保留已生成的部分内容并标注“已停止生成”。
- **快捷按钮**：
  - `解释当前文件`：解释当前打开源文件的主要流程与注意点（需打开文件）。
  - `排查潜在问题`：检查当前文件的潜在 bug、未初始化变量、阻塞延时、中断安全等（需打开文件）。
  - `分析构建错误`：结合诊断信息与最近构建输出定位报错并给修复步骤。
- **代码块**：回答中的 ```` ```c ```` 代码块会单独渲染，右上角有：
  - **插入编辑器**：把该段代码插入到当前编辑器光标处（有选区时替换选区）；插入后可 `Ctrl+S` 保存。若当时在引脚配置视图，会自动切回代码视图。
  - **复制**：复制到剪贴板。
- **清空对话**：面板右上角 `⌫`；对话历史只保存在当前会话内存中，关闭工程或重启软件后清空。
- **上下文开关**：输入框下方复选框“已附带：…”控制是否发送工程上下文，状态存于 `localStorage`（`mk:aiContext`）；面板开关状态存于 `mk:aiOpen`。
- **多轮对话**：每次发送会带上最近 12 条有效 user/assistant 消息（失败的回复不进入历史；连续同角色消息会合并），单条超过 12000 字符时保留首尾并截断中间。

### 附带哪些上下文

开启上下文时，主进程会在 system 提示里追加（`main/core/llmPrompt.ts`）：

| 内容 | 上限 / 规则 |
| --- | --- |
| 工程名与芯片型号 | 取自当前 `.mkproj` |
| 当前打开文件 | 相对路径 + 文件内容，最多 8000 字符（超出保留前 65% 与末尾，中间插入截断说明） |
| 构建/实时诊断 | 仅 `error` / `warning`，最多 15 条（显示 `文件:行:列: 级别: 信息`） |
| 最近构建输出 | 有诊断时附带末尾 60 行，截取最后 2400 字符 |

上下文只影响本次请求，不会写入工程文件。

### 系统提示词

内置提示词要求模型：用简体中文先给结论；代码放 ```` ```c ```` 代码块并优先沿用工程库风格（StdPeriph / 寄存器）；注意 STM32F103 引脚限制（PA13/PA14 默认 SWD、PC13 驱动能力弱、PB3/PB4/PA15 默认 JTAG 等）；分析报错时指出文件与行号；不确定时明确说明，不编造寄存器/API。

---

## 3. 本地离线演示（无需真实 API Key）

仓库自带一个模拟 OpenAI 接口的本地服务，可用于离线体验 AI 助手界面与流程：

```bash
node scripts/mock-llm-server.mjs        # 默认监听 http://127.0.0.1:18080/v1
```

然后在「AI 助手设置」选择预设 **自定义**，API 地址填 `http://127.0.0.1:18080/v1`，模型填 `mock-coder`，无需 API Key，保存即可对话。

- 提示词含“代码 / 蜂鸣器 / 示例”时返回带 ```` ```c ```` 代码块的示例，否则返回普通文本；输入“请只回复两个字母：ok”时回复 `ok`。
- 特殊模型名用于演示错误分支：`error-auth`（401 鉴权失败）、`http-error`（500 服务端错误）、`slow`（每 12 个字符延迟 1.5 s，用于测试“停止”）。
- `GET /mock/last` 返回最近一次请求的 body 与 Authorization 头，便于开发调试/自动化验证。

---

## 4. 错误提示

`LlmErrorCode` 与界面提示：

| 错误码 | 触发场景 | 示例提示 |
| --- | --- | --- |
| `E_LLM_NOT_CONFIGURED` | 未填地址/模型，或远程地址未配置 API Key（本机地址免 Key） | `尚未配置大模型 API Key，请点击 AI 助手右上角 ⚙ 进行设置` |
| `E_LLM_AUTH` | HTTP 401 / 403 | `鉴权失败（HTTP 401）：Invalid API key` |
| `E_LLM_HTTP` | 404、429、5xx 及其它非 2xx，或响应体内 `error` | `接口不存在（HTTP 404）：…` / `请求过于频繁或额度不足（HTTP 429）` / `大模型服务暂时不可用（HTTP 500）` |
| `E_LLM_NETWORK` | DNS / 连接失败 / TLS 等网络错误 | `无法连接大模型服务：fetch failed` |
| `E_LLM_TIMEOUT` | 对话 120 s 或测试连接 20 s 未完成 | `大模型响应超时（超过 120 秒）` |
| `E_LLM_CANCELLED` | 用户点击“停止”或开始新请求取消旧请求 | 消息标记“AI 助手 · 已停止”，不弹错误 |
| `E_LLM_BAD_RESPONSE` | 200 但无法解析、空响应、空内容 | `大模型返回了空内容` |

流式请求被中断时保留已收到的部分文本；出错的消息在对话中显示为红色边框气泡并弹出错误提示，不进入后续历史。

---

## 5. 实现位置

| 文件 | 职责 |
| --- | --- |
| `src/shared/llmPresets.ts` | 预设列表、`isLocalLlmUrl()`（本机地址免 Key 判断） |
| `src/shared/types.ts` | `LlmConfig` / `LlmPublicConfig` / `LlmChatRequest` / `LlmChatResponse` / `LlmTestResult` / `AppEvent.llm-delta` / `MiniKeilApi.llm` |
| `src/main/core/llmConfig.ts` | 默认配置、`maskApiKey()`、`normalizeLlmConfig()`、`toPublicLlmConfig()`、保存前/对话前校验 |
| `src/main/core/llmClient.ts` | `chatCompletionsUrl()`、`streamChatCompletion()`（fetch + SSE 逐行解析 + JSON 回退 + 超时/取消/错误映射，`fetchImpl` 可注入） |
| `src/main/core/llmPrompt.ts` | 系统提示、上下文拼装与截断（文件 8000 字符、诊断 15 条、日志 2400 字符）、历史裁剪与同角色合并 |
| `src/main/controller.ts` | `llmConfig/updateLlmConfig/testLlm/llmChat/cancelLlm`；配置持久化到 `config.json` 的 `llm`；`llm-delta` 通过 `app:event` 推送 |
| `src/renderer/src/components/AssistantPanel.tsx` | 对话面板、流式增量合并、快捷问题、上下文开关、代码块“插入编辑器/复制”、清空/停止 |
| `src/renderer/src/components/AiSettingsDialog.tsx` | 预设/地址/模型/Key/参数设置与测试连接 |
| `src/renderer/src/components/MonacoEditor.tsx` | `insert` 属性：在光标处插入或替换选区并聚焦 |
| `renderer App.tsx` / `Toolbar.tsx` / `MenuBar.tsx` | AI 助手开关（`mk:aiOpen`）、设置入口、把面板挂在工程工作区右侧 |

IPC 通道：`llm:getConfig`、`llm:setConfig`、`llm:test`、`llm:chat`、`llm:cancel`。

测试：`tests/unit/llmConfig.test.ts`（4 项）、`tests/unit/llmClient.test.ts`（8 项，含 SSE 跨块、JSON 回退、401/404/429、网络错误、超时、取消、本机免 Key、坏响应）、`tests/unit/llmPrompt.test.ts`（6 项，上下文/截断/历史裁剪/合并）。

---

## 6. 已知限制

- 仅支持 OpenAI 兼容的 `chat/completions`（Bearer 鉴权 + SSE/JSON 响应）；不支持 Anthropic 原生 `/v1/messages`、Gemini 原生接口或函数调用/工具调用协议。
- 不读取系统 HTTP 代理设置（Node `fetch` 默认行为）；如需走代理，请使用中转网关地址或本机代理软件的 OpenAI 兼容入口。
- `deepseek-reasoner` 等返回 `reasoning_content` 的模型只展示最终 `content`，思考过程不显示。
- 实时检查与构建输出以文本摘要形式作为上下文，不提供代码库语义索引或跨文件自动修改；插入代码需人工确认，不会自动改动源文件。
- 对话记录仅保存在内存，不持久化；重新打开工程或重启后从头开始。
- 长回答受模型上下文窗口限制：超大文件/极长历史会被截断（见上文上限表）。
