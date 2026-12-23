# MiniKeil-F103 开发手册

面向维护者：说明架构、关键模块、扩展方式与测试方法。动手前请先读 [`docs/decisions.md`](decisions.md)。

---

## 1. 技术栈与目录

Electron 45（主进程 CommonJS/ESM 由 electron-vite 打包） + electron-vite 6 + Vite 8 + React 19 + TypeScript 5.9 + Monaco Editor 0.58 + zod 4 + vitest 5。

```text
src/
├─ shared/types.ts         # 唯一类型源：ErrCode、ProjectFile、DownloadResult、MiniKeilApi、Llm* 类型 …
├─ shared/pinoutData.ts    # LQFP48/LQFP64 引脚表、AF 参考、警告（D-16）
├─ shared/memoryLayout.ts  # IROM/IRAM 内存布局：默认值/解析/校验/VTOR 提示/.ld 解析（D-19）
├─ shared/llmPresets.ts    # 大模型预设表与 isLocalLlmUrl()
├─ main/
│  ├─ index.ts             # 生命周期、单实例锁、BrowserWindow、把 controller 事件转发给渲染层
│  ├─ controller.ts        # AppController：所有业务编排（工程/构建/下载/探针/设置/AI 助手）
│  ├─ ipc.ts               # ipcMain.handle 注册，薄封装 controller
│  ├─ core/
│  │  ├─ processRunner.ts  # run(exe,args,opts) → {code,stdout,stderr,timedOut,cancelled,spawnError,durationMs}
│  │  ├─ deviceDb.ts       # STM32F103 型号表、DEV_ID 档位判断、resolveByDevId
│  │  ├─ projectStore.ts   # .mkproj zod schema、读写、路径安全、importCubeProject
│  │  ├─ toolchainLocator.ts # 工具链查找顺序、detectToolchain
│  │  ├─ libraryView.ts    # 中文路径规避：ASCII junction 库视图 + stripSpecFlags
│  │  ├─ cSymbols.ts       # 头文件符号解析（补全，D-15）
│  │  ├─ uvprojxImport.ts  # Keil .uvprojx → .mkproj 导入（D-14）
│  │  ├─ pinConfig.ts      # 引脚校验与 pin_config.c/.h 生成（D-16）
│  │  ├─ memoryLayout.ts   # Flash 链接脚本改写：FLASH/RAM 区域、_estack、end of RAM 注释（D-19）
│  │  ├─ llmConfig.ts      # 大模型配置默认值/清洗/掩码/校验（D-18）
│  │  ├─ llmClient.ts      # OpenAI 兼容 streamChatCompletion（SSE/JSON/错误映射/超时/取消）
│  │  ├─ llmPrompt.ts      # 系统提示 + 上下文拼装与截断 + 历史裁剪/合并
│  │  └─ mutex.ts          # 串行化探针访问
│  ├─ build/
│  │  ├─ compiler.ts       # 编译参数（-mcpu=cortex-m3 -mthumb …）、SRAM 附加宏、单文件编译
│  │  ├─ linker.ts         # 链接参数（显式 -nostdlib 库视图分支）、--print-memory-usage 解析、objcopy
│  │  ├─ artifacts.ts      # readelf 段表、.isr_vector 取初始 SP/Reset、inspectImage
│  │  ├─ manifest.ts       # manifest.json 读写、configHash、checkFreshness
│  │  ├─ diagnostics.ts    # gcc/ld 输出 → Diagnostic[]
│  │  ├─ syntaxLint.ts     # GCC -fsyntax-only 实时检查（D-15）
│  │  └─ buildAll.ts       # 构建流水线：编译→链接→inspect→布局检查→manifest
│  ├─ probe/
│  │  ├─ scripts.ts        # interfaceCfg/targetCfg、session.tcl 生成、ASCII 名清洗
│  │  └─ openocd.ts        # 临时目录会话、日志解析 parseProbeLog、失败判定、错误翻译、probeTarget
│  └─ download/
│     ├─ imageCheck.ts     # checkSramImage / checkFlashImage（不通过则绝不触碰探针）
│     ├─ flashPlugin.ts    # program verify reset exit；强制 Verified OK；eraseFlash
│     └─ sramPlugin.ts     # load_image → dump_image 回读（主机比对，不用 verify_image，见 D-11）→ mww VTOR/reg sp/reg pc/resume；bootpins 模式
├─ preload/index.ts        # contextBridge.exposeInMainWorld('minikeil', api)
└─ renderer/src/
   ├─ App.tsx              # 全局状态、事件订阅、快捷键、自动保存脏文件后构建/下载、AI 面板开关/插入代码
   ├─ monaco/setup.ts      # 只加载 editor worker、自定义主题、语言映射
   ├─ monaco/cCompletion.ts # C/C++ 补全提供器（D-15）
   ├─ types.ts             # 渲染层类型 + api 引用 + errText
   └─ components/          # MenuBar / Toolbar / ProjectTree / EditorTabs / MonacoEditor / OutputPanel / StatusBar / Dialogs / PinoutView / AssistantPanel / AiSettingsDialog
```

`scripts/` 下另有 `cdp.mjs`（CDP 冒烟）与 `mock-llm-server.mjs`（本地模拟 OpenAI 接口，演示/验证 AI 助手）。

## 2. 进程间通信

- preload 暴露 `window.minikeil`（类型见 `src/shared/types.ts` 的 `MiniKeilApi`），渲染层只通过它访问主进程。
- 请求-响应：`ipcRenderer.invoke` ↔ `ipcMain.handle`，通道：

| 域 | 通道 |
| --- | --- |
| 应用 | `app:info` `app:pickDirectory` `app:pickOpenFile` `app:openExternal` |
| 工具链 | `toolchain:detect` `toolchain:chooseGcc` `toolchain:chooseOpenOcd` |
| 工程 | `project:new/open/openDemo/openSample/importCube/save/addFiles/removeFile/readFile/writeFile/close/state` |
| 构建 | `build:build(mode,{clean})` `build:clean(mode)` `build:cancel` |
| 下载 | `download:setMode` `download:probe` `download:start(mode)` `download:cancel` |
| 其他 | `settings:update(patch)` `devices:list` |
| 引脚配置 | `pinout:update(pins)` 保存到 `.mkproj` 的 `pinout.pins`；`pinout:generate(pins, dryRun?)` 生成 `Core/Inc/pin_config.h` + `Core/Src/pin_config.c`，非 dryRun 时写文件、把源文件加入 `Pin Config` 分组、补 `Core/Inc` include 并返回新 `ProjectState` |
| 编辑器智能 | `lint:check(rel, content)`（GCC `-fsyntax-only`，约 50–80 ms） `symbols:list`（工程头文件符号，按工程路径/include 缓存） |
| AI 助手 | `llm:getConfig`（返回掩码公开配置，不含原始 Key） `llm:setConfig(patch)`（保存；`apiKey` 非空则替换，`clearApiKey` 清除） `llm:test(override?)`（20 s 超时、max_tokens 16） `llm:chat(req)`（流式，返回最终文本） `llm:cancel` |

- 主动推送：主进程 `webContents.send('app:event', ev)`，事件联合类型 `AppEvent`：`output`、`build-done`、`progress`、`download-done`、`project-changed`、`mode-changed`、`probe`、`llm-delta`（`{id, text}`，按请求 id 推送流式增量）。渲染层在 `App.tsx`（主事件）与 `AssistantPanel.tsx`（仅 `llm-delta`）各订阅一次。

## 3. 构建流水线（`buildAll.ts`）

0. 校验 `project.memory`（`validateMemoryLayout`，无效直接返回 `E_BUILD_FAILED`，不启动 GCC）；
1. 确保输出目录 `build/<mode>/` 存在；
2. 逐文件编译（`compileFile` → `.o`，目标名取 basename，`uniqueObjectNames` 处理重名），任一错误立即停止并返回全部诊断；
3. 链接（`linkImage`）：`gcc` 调用链接器（经 driver），解析 `--print-memory-usage` 得到 `MemoryUsage{flashUsed,flashTotal,ramUsed,ramTotal}`，再 `objcopy -O ihex / -O binary` 产出 `.hex/.bin`；
4. `inspectImage`：`readelf -l` 取 PT_LOAD 段（lma/vma/filesz/memsz），`objdump -s -j .isr_vector` 取向量表前两字（初始 MSP、Reset_Handler）；
5. 布局检查：Flash 模式 `checkFlashImage(image, device, project.memory)`（复位向量须在配置的 IROM 区间 `origin..origin+size` 且 Thumb 位为 1；未配置时用器件默认 Flash 范围），SRAM 模式 `checkSramImage`（所有段在 RAM 内、初始 SP 合法、Reset 在 RAM 内）；
6. 写 `manifest.json`（含 configHash、各产物大小与 sha256）。

**链接命令两种分支**（`linker.ts`）：若库视图可用（正常情况），走 `D-01` 的 `-nostdlib` 显式 crti/crt0/libc_nano/libgcc 分支；否则退回普通的 `gcc … -o elf`。用户 `ldFlags` 里的 `-specs=*` 会被 `stripSpecFlags` 过滤，避免与显式库冲突。

**SRAM 构建**：`defineFlags('sram')` 追加 `-DUSER_VECT_TAB_ADDRESS -DVECT_TAB_SRAM`，使 `system_stm32f1xx.c` 在 `SystemInit()` 里把 VTOR 设为 `0x20000000`；链接脚本用 `STM32F103C8_SRAM.ld`（全部段落 RAM）。

### 3.1 `.mkproj` 关键字段

`name`、`device`（如 `STM32F103C8`）、`groups[{name,files[]}]`（相对路径，`/` 分隔）、`includes[]`、`defines[]`、`linker{flash,sram}`、`cFlags[]`、`ldFlags[]`、`output{name,dir}`、`download{mode,probe,interface,adapterSpeedKhz,sramBoot,autoBuild}`，以及可选 `memory{flash:{origin,size},ram:{origin,size}}`（字节，D-19）、`pinout{pins}`（D-16）。加载时经 zod 校验；所有文件读写用 `resolveInside()` 防止路径穿越。

### 3.2 编辑器实时检查与补全（D-15）

- **`core/cSymbols.ts`**：零依赖 C 头文件扫描器。`parseHeaderSymbols(text)` 纯函数（可单测）提取 `#define`（对象宏/函数宏，跳过 `__XXX_H` 防重宏）、函数原型与 `static inline` 定义（生成 `${1:参数名}` 参数片段）、`typedef`/结构体/枚举/枚举值、`extern` 变量；`collectProjectSymbols(projectDir, project)` 遍历 include 目录与工程树内 `.h/.hpp`（跳过 build/out/node_modules 等，最多 900 文件、单文件 1 MiB），按首次出现去重（函数/类型优先于同名宏）。`controller.cSymbols()` 按 `filePath|includes` 缓存，工程切换/保存/写头文件时失效。
- **`build/syntaxLint.ts`**：`syntaxLint({projectDir, project, device, mode, gcc, rel, content})` 把未保存缓冲区写到 `build/<mode>/.lint/<rel>`（保留相对路径），以工程 flags 加 `-fsyntax-only` 编译该临时文件（原始文件目录追加 `-I` 使相对 `#include` 可解析），`parseGccDiagnostics` 解析后将临时路径诊断映射回 `rel`，返回 `LintResult{diagnostics, cancelled, durationMs}`；单次超时 8 s，支持 `AbortSignal`（controller 仅保留最新一次检查）。
- **渲染层**：`monaco/cCompletion.ts` 注册 `c`/`cpp` 的 `CompletionItemProvider`（工程符号 + 关键字 + 10 个片段，`setCompletionSymbols()` 由 `App.tsx` 在项目变化时从 `symbols:list` 注入）；`App.tsx` 对当前活动 C/C++ 文件内容做 550 ms 防抖调用 `lint.check`（序列号防止过期响应覆盖），把结果通过 `MonacoEditor` 以独立 marker owner `minikeil-live` 标到波浪线（与构建诊断 owner `minikeil` 分离），状态栏 `.status-live` 显示计数并可开关（localStorage `mk:liveCheck`）。仅 C/C++ 翻译单元检查；头文件、汇编不触发。

### 3.3 图形化引脚配置（D-16）

- **`shared/pinoutData.ts`**：LQFP48（C 系列 48 脚）与 LQFP64（R 系列 64 脚）引脚表（编号/名称/别名/kind/端口位号）、`AF_OPTIONS` 复用信号参考（含 `remap` 标记与建议模式）、`PIN_CAUTION_NOTES` 特殊引脚提醒、固定引脚说明；`packageOfDevice()` 按型号字母 C→LQFP48、R→LQFP64。
- **`main/core/pinConfig.ts`**：`normalizePinSettings()` 清洗键名/丢弃 reset/裁剪字段；`planPins()` 校验封装、引脚存在性、标签为合法 C 标识符（拒绝关键字与重复）、汇总特殊引脚警告与重映射警告；`buildPinConfig(deviceId, pins, {stdPeriph})` 生成两文件：头文件含 `pin_config_init()` 声明与 `<LABEL>_PORT`/`<LABEL>_PIN` 宏（StdPeriph 用 `GPIO_Pin_n`，寄存器模式用 `((uint16_t)0x....U)`）；源文件 StdPeriph 版用 `RCC_APB2PeriphClockCmd`+`GPIO_InitTypeDef`+`GPIO_SetBits/ResetBits` 初始电平，寄存器版写 `RCC->APB2ENR`、`GPIOx->CRL/CRH`（4 位 CNF/MODE 半字节，见 `registerNibble`）与 `GPIOx->BSRR`；`usesStdPeriphLibrary()` 由 `USE_STDPERIPH_DRIVER` 宏或 include 路径判断；文件路径常量 `PIN_CONFIG_HEADER_REL`/`PIN_CONFIG_SOURCE_REL`/`PIN_CONFIG_GROUP`。
- **`controller.updatePinout` / `generatePinConfig`**：`generatePinConfig` dryRun 只返回文件用于预览；正式生成先写文件再 `saveProject`，把 `Core/Src/pin_config.c` 从其它分组去重后加入 `Pin Config` 分组（头文件不进分组，因为构建会编译分组内所有文件）。
- **渲染层 `components/PinoutView.tsx`**：SVG 封装图（`ChipSvg`，四边引脚布局/旋转文字/`data-pin` 便于测试）；右侧详情面板按引脚类型显示模式按钮/速度/初始电平/复用信号/标签；标签输入即时校验；本地状态 420 ms 防抖调用 `pinout.update` 自动保存，`canon()` 规范化比较避免与 `project-changed` 回写冲突；预览抽屉显示生成文件、警告、复制与编辑器打开。`App.tsx` 用 `centerView: 'code' | 'pinout'` 在编辑器区域与 Pinout 视图间切换（项目切换/关闭时复位为 code）；`Toolbar`/`MenuBar` 增加“引脚配置”入口与激活态。
- **`.mkproj`**：`projectStore.ts` 的 zod schema 增加可选 `pinout: { pins: Record<string, {mode,speed?,initial?,label?,signal?}> }`，旧工程无此字段照常加载。

### 3.4 AI 助手（D-18）

- **配置**（`core/llmConfig.ts`）：`DEFAULT_LLM_CONFIG`（DeepSeek / `https://api.deepseek.com/v1` / `deepseek-chat`）；`normalizeLlmConfig()` 合并并清洗（preset 只接受白名单、温度 0–2、maxTokens 16–8192）；`maskApiKey()` 输出 `sk-••••abcd` 样式；`toPublicLlmConfig()` 去掉原始 Key 只给 `hasApiKey`/`apiKeyHint`；`validateLlmBaseConfig()` 在保存时校验 URL 协议与模型名；`validateLlmForChat()` 额外要求远程地址必须有 Key（`isLocalLlmUrl()` 识别 localhost/127.0.0.1/::1，本机 Ollama 免 Key）。原始配置存于 `config.json` 顶层的 `llm` 字段，不放在 `Settings` 里避免经 `app:info` 下发。
- **请求**（`core/llmClient.ts`）：`chatCompletionsUrl(baseUrl)` 末尾追加 `/chat/completions`（已是完整地址则原样使用）；`streamChatCompletion({ baseUrl, apiKey, model, messages, temperature?, maxTokens?, signal?, timeoutMs?, onDelta?, fetchImpl? })` 用 Node 全局 `fetch`，`stream: true`，`Authorization: Bearer <key>`；响应 `text/event-stream` 时用 `TextDecoder(stream)` + 行缓冲逐条解析 `data:`，抽取 `choices[0].delta.content`（兼容 `message.content` 与数组内容片段）并触发 `onDelta`，遇到 `[DONE]` 停止；`application/json`（或网关无视 stream 直接回 JSON）走整包解析回退；默认 120 s 超时（`AbortController` + timer），外层 `signal` 取消映射 `E_LLM_CANCELLED`，超时 `E_LLM_TIMEOUT`；HTTP 401/403→`E_LLM_AUTH`，404/429/5xx→`E_LLM_HTTP` 并提取响应体 `error.message`/`message`/`msg`，网络异常 `E_LLM_NETWORK`，空/非法 JSON/空内容 `E_LLM_BAD_RESPONSE`。
- **提示词**（`core/llmPrompt.ts`）：`buildChatMessages({history, context})` 生成 `[system, …history]`。system = 固定中文角色提示（STM32F103/StdPeriph/CMSIS，代码用 ```` ```c ```` 代码块，引用实际限制，不编造 API）+ `buildContextBlock(context)`（工程名/芯片、当前文件 `truncateMiddle(…, 8000)`、仅 error/warning 且最多 15 条诊断、最近构建输出末尾 2400 字符）；history 过滤空白、仅保留 user/assistant、取最近 12 条、单条超 12000 字符保留首尾截断，并把连续同角色消息合并（避免失败/停止的回复被丢弃后出现连续 user 导致部分服务端拒绝）。
- **控制器**（`controller.ts`）：`llmConfig()` / `updateLlmConfig(patch)`（非空 `apiKey` 替换、`clearApiKey` 清空、空字符串保持原值）/ `testLlm(override?)`（20 s 超时、`max_tokens: 16`）/ `llmChat(req)`（新请求会 abort 上一个；`onDelta` 经 `this.send({type:'llm-delta', id, text})` 推给渲染层，结束后返回 `LlmChatResponse`）/ `cancelLlm()`；`dispose()` 一并 abort。
- **界面**：`AssistantPanel.tsx` 挂在 `.workspace` 最右侧（宽 360px，关闭时 `hidden` 但保持挂载以保留会话）；按请求 id 累积 `llm-delta` 增量，结束后以返回值定稿；`splitAssistantContent()` 把回答切成文本与 ```` ``` ```` 代码块（未闭合围栏按代码块渲染，支持流式过程）；代码块“插入编辑器”经 `App.insertAiCode()` 设置 `insertReq{text, nonce}` 传给 `MonacoEditor`，后者在 `executeEdits('ai-insert')` 于光标处插入（有选区替换）并触发 `onChange` 进脏缓冲，再由用户 `Ctrl+S` 保存。`AiSettingsDialog.tsx` 负责预设/地址/模型/Key/温度/tokens 表单、清除 Key、测试连接。面板开关存 `localStorage mk:aiOpen`，上下文开关存 `mk:aiContext`。
- **离线模拟服务**：`scripts/mock-llm-server.mjs`（`POST /v1/chat/completions` 支持 SSE/JSON，`GET /mock/last` 取最近请求；特殊模型 `slow`/`error-auth`/`http-error` 用于测试停止与错误分支）。
- **扩展点**：新增服务商只需在 `shared/llmPresets.ts` 加一项预设；若协议不是 OpenAI 兼容 `/chat/completions`，需在 `llmClient.ts` 增加适配分支并保留 `StreamChatResult` 返回结构。

### 3.5 内存布局（IROM / IRAM，D-19）

- **纯函数（`shared/memoryLayout.ts`）**：`defaultMemoryLayout(device)` 取器件默认（`origin=flashBase/ramBase`，`size=flashKb*1024/ramKb*1024`）；`validateMemoryLayout(layout, device)` 检查 origin 为非负 32 位整数且 4 字节对齐、size 为正整数且 4 字节倍数、区域落在 `flashBase..flashBase+flashKb*1024` / `ramBase..ramBase+ramKb*1024` 内；`vtorWarning(layout, device)` 在 IROM 起点≠Flash 基址时给出 `SCB->VTOR = 0x…` 提示，非 `0x200` 对齐时另给对齐警告；`parseHexAddress`/`parseKbSize`/`layoutToInputs`/`inputsToLayout` 负责表单转换；`parseMemoryLayoutFromLd(text)` 从 `.ld` 的 `FLASH`/`RAM` 区域解析布局（供界面回填与新旧工程兼容）。
- **链接脚本改写（`main/core/memoryLayout.ts`）**：`patchLinkerScriptText(text, layout)` 用正则仅替换 `FLASH (…) : ORIGIN = 0x…, LENGTH = …`、`RAM (…) : ORIGIN = …, LENGTH = …` 的数值（长度格式化为整数 KB，如 `32K`）、`_estack = 0x…` 与 `end of RAM (N KiB)` 注释，其余原样保留；缺区域返回错误，缺 `_estack` 返回警告；`applyMemoryLayoutToLinkerScript(projectDir, project, layout)` 只处理 Flash 链接脚本，无变化不写盘。
- **控制器**：`newProject` 写入默认 `memory` 并应用；`saveProject` 若带 `memory` 先校验（抛“内存布局无效：…”）再应用（失败抛“更新链接脚本失败：…”），随后写 `.mkproj`；`runBuild` 在输出面板打印当前布局与 VTOR 提示；`startDownload` 对 Flash 模式传 `project.memory` 给 `checkFlashImage`；`devices.list` 暴露 `flashBase`/`ramBase`。
- **指纹**：`manifest.ts` 的 `configHash` 纳入 `memory`，改布局即令旧产物过期。
- **Keil 导入（`uvprojxImport.ts`）**：读取 `Target/OnChipMemories/IROM`、`IRAM` 的 `StartAddress`/`Size`；候选布局有效则写入 `memory` 并用 `patchLinkerScriptText` 生成 Flash `.ld`（备注“已继承 Keil 内存布局…”，偏移时附 VTOR 提示）；无效则回退器件默认容量并备注说明；SRAM `.ld` 始终按器件默认 RAM 生成。
- **界面（`Dialogs.tsx` 的 `OptionsDialog`）**：打开时读取 Flash `.ld` 解析回填（无 `memory` 或手改 `.ld` 均以实际脚本为准）；切换芯片且字段仍为旧芯片默认时跟随为新芯片默认；“恢复芯片默认”按钮 `data-action="mem-default"`；输入框 `mem-flash-origin`/`mem-flash-size`/`mem-ram-origin`/`mem-ram-size`，即时显示 `.mem-error`（`role="alert"`）与 `.mem-warning`，提交时再校验一次并由 `onSave({...data, memory})` 交给 `project.save`。

## 4. OpenOCD 会话

- `runOcdSession(cfg, {adapter, adapterSpeedKhz, commands, runner?, tempRoot?})`：
  1. 在 `%TEMP%/minikeil-f103/ocd-xxxx/` 写 `session.tcl`（ASCII）：`adapter speed <khz>` + 命令列表；
  2. 参数：`-l openocd.log -s <scriptsDir> -f interface/<stlink|jlink>.cfg -f target/stm32f1x.cfg -f session.tcl`；
  3. 返回 `{exitCode, log, timedOut, cancelled, spawnError, durationMs}`；末尾清理临时目录。
- 下载插件先把镜像复制到 `%TEMP%/minikeil-f103/<flash|sram>-xxxx/image.{elf,bin}`（纯 ASCII 文件名），脚本里用正斜杠路径。
- `probeTarget`：`init; flash probe 0; reset run; shutdown` → `parseProbeLog` 解析 `SWD DPIDR`、`device id`、`flash size`、适配器名。
- 错误判定与文案：`ocdFailed` / `ocdErrorLines` / `explainOcdFailure`。
- **不要用 `verify_image` 校验 SRAM**：STM32F1 的 work area 就在 `0x20000000`（4 KiB），`verify_image` 会把 CRC 算法下载到那里运行，覆盖刚写入的 SRAM 映像；SRAM 插件因此改用 `dump_image` 回读 + 主机 `firstMismatch()` 比对（D-11）。`program … verify` 用于 Flash 不受影响。

**扩展一个下载模式**：在 `DownloadMode` 加值 → `download/` 新插件函数（返回 `DownloadResult`）→ `controller.startDownload` 分派 → 渲染层 `Toolbar`/`OutputPanel` 文案。插件必须接受可选 `runner` 以便 mock 测试。

## 5. 如何扩展

- **新增 STM32F103 型号**：在 `deviceDb.ts` 对应容量档数组补一行（`id/flashKb/ramKb/devIdBase?`）并加单测；模板/链接脚本按需在 `projectStore.newProject` 里替换容量常量。
- **新增 IPC**：`shared/types.ts` 的 `MiniKeilApi` 加签名 → `ipc.ts` `handle` → `preload/index.ts` 映射 → 渲染层调用。四步缺一不可，否则 `typecheck` 会报错。
- **新增诊断模式**：改 `build/diagnostics.ts` 并在 `tests/unit/diagnostics.test.ts` 补用例。
- **新增工程模板**：放 `resources/templates/<name>/`，在 `buildControllerPaths` 确认打包后路径（开发期用工作区 `resources/`，打包后 `process.resourcesPath`）并让 `newProject` 可选中它。
- **Keil `.uvprojx` 导入**：`src/main/core/uvprojxImport.ts`（零依赖 XML 解析 + 映射到 `ProjectFile`）；`controller.openProject` 按扩展名分派，导入提示经 `ProjectState.notes` 传给界面。替换用的 GCC 启动文件、`core_cm3.c`、链接脚本取自 `resources/templates/stm32f103-stdperiph/`。
- **扩展封装/器件引脚**：`src/shared/pinoutData.ts` 增加封装引脚表并让 `packageOfDevice()` 识别型号前缀；代码生成无需改动即可按新表工作，同步在 `tests/unit/pinConfig.test.ts` 补封装测试。
- **增加引脚功能**：`PinMode` 增加取值 → `pinoutData.ts` 的标签/提示 → `pinConfig.ts` 的 `STDP_MODE` 与 `registerNibble` 映射 → `PinoutView.tsx` 的 `MODE_GROUPS`；两边都补测试。

## 6. 测试

| 层 | 位置 | 命令 | 说明 |
| --- | --- | --- | --- |
| 单元 | `tests/unit` | `npm test` | 诊断解析、设备库、映像检查、OpenOCD 脚本生成、工程存储、Keil 导入解析、头文件符号解析（`cSymbols.test.ts`）、引脚封装表与代码生成（`pinConfig.test.ts`）、大模型配置/客户端/提示词（`llmConfig.test.ts`、`llmClient.test.ts`、`llmPrompt.test.ts`）、内存布局校验与链接脚本改写（`memoryLayout.test.ts`）；纯函数与注入式 `fetchImpl`，毫秒级 |
| 集成（内存布局） | `tests/integration/memoryLayout.test.ts` | `npm test` | 最小模板默认布局基线；`IROM 0x08004000/32K + IRAM 0x20001000/12K` 真实 Flash 构建（总量/SP/向量表与 RAM 段范围）、`configHash` 过期、SRAM 模式保持默认；无效布局构建前被拒（`E_BUILD_FAILED`） |
| 集成（引脚代码） | `tests/integration/pinout.test.ts` | `npm test` | 生成 `pin_config.c/.h` 后在 StdPeriph 模板（Flash+SRAM）与最小 CMSIS 模板（寄存器版 Flash）中真实编译链接，并检查 `build/*/obj/pin_config.c.o` |
| 集成（实时检查） | `tests/integration/lint.test.ts` | `npm test` | 真实 GCC `-fsyntax-only`：干净模板 0 错误且不改磁盘、注入语法错误报原相对路径与行号、取消信号 |
| 集成（真实 gcc） | `tests/integration/build.test.ts` | `npm test` | 复制 `samples/stm32-pc13` 到临时目录，真实编译链接 Flash/SRAM，验证 manifest、新鲜度、错误诊断 |
| 集成（mock OpenOCD） | `tests/integration/download-mock.test.ts` | `npm test` | 注入 fake `runner`：读生成的 session.tcl 并写假日志，覆盖 Flash/SRAM/探针成功与失败路径、SRAM 不碰 Flash 断言 |
| 硬件在环 | `tests/hw/hardware.test.ts` | `npm run test:hw` | 需要 ST-Link/J-Link + F103 板；HW-01~HW-06 |
| 界面冒烟 | `scripts/cdp.mjs` | 手动 | 以 `--remote-debugging-port=9222` 启动应用后用 Chrome DevTools 协议执行 `eval` / 截图 |

**硬件测试环境变量**：`MINIKEIL_ADAPTER`（`stlink` 默认 / `jlink`）、`MINIKEIL_ADAPTER_KHZ`（默认 1000）。

**界面冒烟脚本速查**（先启动应用：`env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe . --disable-gpu --remote-debugging-port=9222`）：

```bash
node scripts/cdp.mjs eval "document.querySelector('.tool-btn.primary').click(); 'ok'"
node scripts/cdp.mjs eval "await window.minikeil.project.openDemo()"
node scripts/cdp.mjs shot shot-build.png

# AI 助手离线联调：另开终端运行模拟大模型（SSE），再通过界面设置或 IPC 指向它
node scripts/mock-llm-server.mjs 18080
node scripts/cdp.mjs eval "await window.minikeil.llm.setConfig({ preset:'custom', baseUrl:'http://127.0.0.1:18080/v1', model:'mock-coder', clearApiKey:true })"
curl -s http://127.0.0.1:18080/mock/last   # 查看主进程实际发出的 system/上下文请求
```

## 7. 编码约定

- 主进程不做 `any` 泄漏到渲染层；跨进程数据必须能在 `structuredClone` 中传递（无函数/类实例）。
- 所有外部进程走 `runner`，禁止在核心逻辑里直接 `child_process`；超时与取消必须传下去。
- 诊断与日志用中文面向用户；错误码用英文 `E_*` 稳定不变。
- 渲染层不直接拼错误文案，`errText(code)` 统一映射。
- 提交前跑 `npm run typecheck && npm test`；改动构建/下载核心必须同步更新对应测试；真实环境结论回填 `docs/decisions.md` 与实施规划文档。
- 不改 `../stm32编译器软件案例/` 下的任何文件（只读参照与夹具）。
