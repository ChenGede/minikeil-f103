# MiniKeil-F103

仿 Keil μVision 的 STM32F103 桌面开发工具（Windows / Electron）：**编辑 C 代码 → 一键构建 → Flash 烧录或 SRAM 在线下载，全部在同一个界面完成**。面向的典型用户是手里有一块 STM32F103C8T6 最小系统板 + ST-Link V2 的学习者与嵌入式初学者。

- 技术栈：Electron 45 + electron-vite 6 + React 19 + TypeScript + Monaco Editor（C 语法高亮/错误波浪线）+ zod；构建与烧录直接调用 `arm-none-eabi-gcc` 与 OpenOCD，不依赖 Keil / CubeIDE。
- 工程文件：单个可读的 `*.mkproj`（JSON），可直接放进 Git。
- 兼容 Keil：可直接“打开工程”选择 Keil MDK 5 的 `.uvprojx`（以及旧版 `.uvproj`），自动转换为 `.mkproj` 并替换为 GCC 可用的启动文件/内核文件/链接脚本，原 Keil 工程不被修改（见 [docs/keil-uvprojx-import.md](docs/keil-uvprojx-import.md)）。
- 图形化引脚配置（Pinout）：在 LQFP48/LQFP64 芯片图上点击引脚，选择输出/输入/模拟/复用功能与标签，生成 `pin_config.c/.h` 并加入工程（StdPeriph 与最小 CMSIS 两种模板都支持，见 [docs/pinout.md](docs/pinout.md)）。
- AI 助手（调用大模型）：右侧对话面板，对接任意 OpenAI 兼容接口（DeepSeek / 通义千问 / Kimi / GLM / OpenAI / 本机 Ollama 或自定义中转），支持流式回答、携带工程与当前文件上下文、代码块一键插入编辑器；API Key 仅保存在本机配置并以掩码显示（见 [docs/ai-assistant.md](docs/ai-assistant.md)）。
- 内存布局（IROM / IRAM）：在“工程选项”里指定代码（Flash）与变量（RAM）的起始地址与大小，保存时自动改写 Flash 链接脚本的 `MEMORY` 与 `_estack`，构建前校验芯片物理范围，IROM 偏移时提示设置 `SCB->VTOR`；Keil 导入会继承 `<OnChipMemories>` 的 IROM/IRAM（见 [docs/memory-layout.md](docs/memory-layout.md)）。
- 双下载模式：**Flash**（掉电保存，重启后仍运行）与 **SRAM**（不写 Flash，适合频繁调试、延长 Flash 寿命）。

> 详细文档：[用户手册](docs/user-manual.md) · [开发手册](docs/dev-manual.md) · [测试报告](docs/test-report.md) · [架构决策记录](docs/decisions.md)

---

## 快速开始

前置条件：Node.js 20+；Windows 10/11；另行准备 arm-none-eabi-gcc 与 OpenOCD（推荐 xPack 发行版），并在应用欢迎页选择工具链目录，或通过环境变量指定。源码仓库不包含工具链二进制。

```bash
cd minikeil-f103
npm install
npm run build               # 编译主进程 / preload / 渲染层到 out/
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe . --disable-gpu
# 或开发模式：npm run dev
```

启动后：

1. 欢迎页 → **打开示例工程（stm32-pc13）**（或“新建工程…”）；
2. 工具栏点 **构建**（F7），底部输出面板显示编译/链接日志与 Flash/RAM 占用；
3. 开发板通过 SWD 接好 ST-Link → 工具栏点 **探测** 确认芯片识别为 STM32F103C8/CB；
4. 工具栏 **Flash / SRAM** 切换下载模式，点 **下载**（F8）→ 下载日志面板显示 OpenOCD 过程与校验结果。

**打包**：运行 `npm run dist` 生成免安装目录，或 `npm run dist:setup` 生成 NSIS 安装包。如需把 GCC 与 OpenOCD 随软件分发，请自行将其放入 `resources/.tools/` 后再打包（工具链体积较大，未包含在本仓库中）。

### 常用脚本

| 命令 | 说明 |
| --- | --- |
| `npm run build` | 构建 `out/`（主进程 `out/main`、preload、渲染层 `out/renderer`） |
| `npm run dev` | electron-vite 开发模式（热更新） |
| `npm run typecheck` | `tsc --noEmit` 检查 node 与 web 两个工程 |
| `npm test` | 单元测试 + 真实 gcc 集成测试 + mock OpenOCD 下载测试（不需要开发板） |
| `npm run test:hw` | **真板**硬件测试（需 ST-Link + STM32F103 开发板，见测试报告） |
| `npm run dist` | electron-builder 生成免安装目录（`dist/win-unpacked`） |
| `npm run dist:setup` | electron-builder 生成 NSIS 安装包 |

## 功能一览

| 模块 | 能力 |
| --- | --- |
| 编辑 | Monaco 编辑器、C/C++ 高亮、多标签、未保存标记、Ctrl+S、问题列表点击跳转到出错行并画波浪线；**代码自动补全**（工程头文件解析出的函数/宏/类型/枚举/变量 + 关键字与代码片段，输入自动弹出或 Ctrl+Space，函数自动带参数占位符）；**输入时实时语法检查**（GCC `-fsyntax-only` 检查未保存缓冲区，约 0.55 s 防抖，错误/警告波浪线 + 状态栏计数，可点击开关） |
| 工程 | 新建（两种模板：STM32F10x 标准外设库 V3.5.0 / 最小寄存器版，支持 C8/CB）、打开/保存、最近工程、**直接打开 Keil `.uvprojx`/`.uvproj` 工程**、导入 CubeMX 工程目录、打开示例、添加/移除源文件、工程选项（含 **IROM/IRAM 内存布局**：起始地址 + 大小、芯片物理范围提示、即时校验、VTOR 警告、恢复芯片默认）；**图形化引脚配置**（LQFP48 C 系列 / LQFP64 R 系列，点击选功能→自动保存→生成 `Core/Inc/pin_config.h`、`Core/Src/pin_config.c` 并加入 `Pin Config` 分组） |
| AI 助手 | 工具栏“✦ AI 助手”打开右侧对话面板；调用 OpenAI 兼容 `/chat/completions`（流式 SSE + JSON 回退）；预设 DeepSeek/通义千问/Moonshot/智谱/OpenAI/Ollama/自定义；可携带工程名、芯片、当前文件（≤8000 字符）、诊断（≤15 条）与构建日志；快捷问题（解释当前文件/排查潜在问题/分析构建错误）；回答代码块可“插入编辑器光标处”或复制；支持停止生成、测试连接；API Key 主进程保存、界面仅显示掩码 |
| 构建 | 逐文件编译（并行安全串行、去重目标名）+ 链接；Flash/SRAM 两套产物分目录存放互不覆盖；`manifest.json` 记录哈希与配置指纹（含内存布局）；Flash 构建前校验 IROM/IRAM 布局与产物范围（越界报 `E_FLASH_RANGE`），`--print-memory-usage` 解析为状态栏占用条 |
| 诊断 | 解析 gcc/ld 常见报错：`error/warning` 行列号、`undefined reference`、`multiple definition`、`region overflowed`、`cannot find -l` 等，映射为可点击的问题条目；**实时诊断**在编辑时以 GCC 语法检查当前 C/C++ 文件，临时副本写入 `build/<mode>/.lint/` 不改磁盘源码，结果映射回原工程相对路径与行号 |
| 下载 | Flash：`program <elf> verify reset`；SRAM：容量预检 → `load_image` → `dump_image` 回读并由主机逐字节校验 → VTOR 重映射 → 设置 MSP/PC → `resume`（或 BOOT 引脚模式）；脚本中**不含**任何 Flash 操作 |
| 探针 | OpenOCD 会话探测 DPIDR / DEV_ID / Flash 容量并匹配具体型号；错误翻译成用户能看懂的中文建议 |
| 安全 | 下载前自动检查产物新鲜度（源码、链接脚本、配置哈希），过期则自动重建或明确报 `E_BUILD_STALE`；构建/下载可取消（杀进程树）；探针访问串行化 |

## 目录结构

```text
minikeil-f103/
├─ src/
│  ├─ shared/types.ts            # 主/渲染共享类型：工程文件、错误码、IPC 接口、大模型配置/对话类型
│  ├─ shared/pinoutData.ts       # LQFP48/LQFP64 引脚表、复用功能参考、特殊引脚提醒
│  ├─ shared/memoryLayout.ts     # IROM/IRAM 内存布局：默认值、输入解析/格式化、校验、VTOR 提示、解析 .ld
│  ├─ shared/llmPresets.ts       # 大模型服务预设（Base URL / 推荐模型）与本机地址判断
│  ├─ main/                      # Electron 主进程
│  │  ├─ index.ts                # 窗口、单实例、事件转发
│  │  ├─ controller.ts           # 应用控制器：工程/构建/下载/探针/AI 助手调度
│  │  ├─ ipc.ts                  # IPC 注册（app/toolchain/project/build/download/settings/devices/llm）
│  │  ├─ core/                   # processRunner、deviceDb、projectStore、toolchainLocator、libraryView、cSymbols、uvprojxImport、pinConfig、memoryLayout（改写 ld）、llmConfig、llmClient、llmPrompt
│  │  ├─ build/                  # compiler、linker、buildAll、artifacts、manifest、diagnostics、syntaxLint
│  │  ├─ probe/                  # scripts（OpenOCD 脚本生成）、openocd（会话/日志解析/错误翻译）
│  │  └─ download/               # flashPlugin、sramPlugin、imageCheck
│  ├─ preload/index.ts           # contextBridge 暴露 window.minikeil
│  └─ renderer/src/              # React 界面（MenuBar/Toolbar/ProjectTree/EditorTabs/MonacoEditor/OutputPanel/StatusBar/Dialogs/PinoutView/AssistantPanel/AiSettingsDialog）+ monaco/{setup,cCompletion}
├─ resources/templates/stm32f103-min/        # 最小寄存器模板（Core、Drivers、两份 ld、mkproj 模板）
├─ resources/templates/stm32f103-stdperiph/  # 标准外设库 V3.5.0 模板（Core、Libraries、两份 ld、mkproj 模板）
├─ samples/stm32-pc13/           # 示例工程（PB12 低电平触发有源蜂鸣器嘀嘀嘀 + PC13 LED + UART + SysTick），可一键打开
├─ tests/unit/                   # 单元测试：诊断解析、设备库、映像检查、脚本生成、工程存储、Keil 导入解析、头文件符号解析、内存布局
├─ tests/integration/            # 真实 gcc 构建、mock OpenOCD 下载、内置工具链独立构建、自定义内存布局构建
├─ tests/hw/                     # 真板测试（HW-01 ~ HW-06）
├─ scripts/cdp.mjs               # 冒烟脚本：通过 Chrome DevTools 协议驱动运行中的窗口
├─ scripts/mock-llm-server.mjs   # 本地模拟大模型服务（离线演示/自动化验证 AI 助手）
├─ electron-builder.yml          # 打包配置（extraResources 带上 .tools/templates/samples）
├─ LICENSE                       # MIT 许可证
└─ docs/                         # 用户/开发/测试文档与决策记录（ai-assistant.md / pinout.md / memory-layout.md 等专题说明）
```

## 验证状态（截至 2026-12-23）

| 项目 | 状态 |
| --- | --- |
| 单元测试 + 真实 gcc 集成构建 + mock OpenOCD + Keil 导入 + 类型补全/实时检查 + 图形化引脚配置 + AI 助手 + 内存布局（20 文件 132 项） | ✅ 全部通过（`npm test`，含“仅用内置 `.tools` 构建 Flash+SRAM”“StdPeriph 模板工程 Flash+SRAM 构建”“Keil `.uvprojx` 导入后构建”“`-fsyntax-only` 实时诊断”“头文件符号解析”“引脚封装表/StdPeriph 与寄存器代码生成/特殊引脚警告”“生成的 pin_config.c 在 StdPeriph 与最小模板工程中真实编译链接”“SSE 流式/JSON 回退/HTTP 错误/超时/取消/本机免 Key”“上下文拼装与截断/历史合并”“IROM/IRAM 校验与 ld 改写/解析”“自定义布局下真实 Flash 构建（IROM 偏移、IRAM 缩容，SRAM 模式保持默认）”“无效布局构建前被拒”用例） |
| 内存布局（打包版 CDP 实测） | ✅ “工程选项”显示芯片物理范围与默认 `0x08000000/64`、`0x20000000/20`；IROM 改 128 即时红字提示越界且保存被拦截（文件不变）；填入 `0x08004000/32` 出现 `SCB->VTOR = 0x08004000` 警告；保存后 `.mkproj` 写入 `memory`、`STM32F103C8_FLASH.ld` 改为 `ORIGIN = 0x08004000, LENGTH = 32K`（SRAM ld 不动）；重开选项回显一致；构建成功且输出显示内存布局与 VTOR 提示、`FLASH 920 B / 32 KB`，ELF `.isr_vector` 位于 `0x08004000`、入口 `0x080042c9`；自定义 IRAM `0x20001000/12K` 保存后 `_estack = 0x20004000`、RAM 总量 12 KB、初始 SP `0x20004000`；“恢复芯片默认”并保存后 ld 与 `.mkproj` 还原（SRAM 模式仍为 20 KB） |
| AI 助手（打包版 CDP + 模拟服务实测） | ✅ 设置对话框预设/地址/模型/Key/温度/参数保存与掩码显示；测试连接 `✓ 连接成功（68 ms）：ok`；流式回复、停止生成、多轮历史携带、清空对话；代码块“插入编辑器”并保存进 `Core/Src/main.c`；401 鉴权失败与错误气泡提示；上下文包含工程名/芯片/当前文件；原始 Key 不出现在界面 DOM |
| 图形化引脚配置（打包版 CDP 实测） | ✅ PasswordBox 工程打开 Pinout 视图显示 48 脚 LQFP48；点击 PB12 → 推挽输出 10 MHz 初始高电平 标签 BUZZER → 自动保存到 `.mkproj` → “生成代码并加入工程”写入 `pin_config.c/.h` 并加入 `Pin Config` 分组、预览显示 StdPeriph 代码 → 构建 Flash 成功（0 新错误）；“在编辑器中打开”可查看生成头文件，重进视图配置仍保留；切换为 LQFP100 型号时显示不支持提示 |
| 编辑器智能提示（打包版 CDP 实测） | ✅ 变量补全：PasswordBox 工程解析 8004 个头文件符号；输入 `GPIO_In` 弹出 `GPIO_Init`/`GPIO_InitTypeDef` 等并带签名，回车插入 `GPIO_Init(GPIOx, GPIO_InitStruct)` 参数片段；实时检查：合法 `USER/main.c` 0 错误（约 54–81 ms），注入语法错误后约 0.6 s 内显示红色波浪线与状态栏“实时检查 · 1 错误”，点击状态栏可开关并即时清除/恢复标记 |
| Electron 界面冒烟（欢迎页、打开示例、Monaco 高亮、构建、切 SRAM、诊断跳转、错误提示） | ✅ 通过（CDP 截图与 DOM 断言） |
| 打包（electron-builder） | ✅ `dist/win-unpacked/MiniKeil-F103.exe`（约 660 MB，含内置工具链）与 NSIS 安装包 `dist/MiniKeil-F103-0.1.0-setup.exe`（约 186 MB）；已从 `C:\Windows` 工作目录启动验证工具链全部指向 `resources/.tools/`，打开示例后 Flash/SRAM 构建成功、探针探测成功；安装流程未实际执行 |
| **真板测试（ST-Link V2 + STM32F103C8T6，2026-12-21）** | ✅ **HW-01 ~ HW-06 全部通过**：探测识别 `DPIDR 0x1ba01477` / DEV_ID `0x410` / Flash 64 KiB；Flash 下载 `Verified OK` 并复位；SRAM 下载回读校验通过且**固件确实从 SRAM 运行**（重连后向量表完好、`s_ms_ticks` 持续增长）；SRAM 下载前后 Flash 全片 dump 完全一致 |
| SRAM 调试器引导（`mww 0xE000ED08`、`reg sp`、`reg pc`、`resume`） | ✅ 真板实测有效（OpenOCD 0.12.0）；SRAM 校验改用 `dump_image` + 主机比对，避开 `verify_image` 覆盖 work area 的问题（`docs/decisions.md` D-11） |
| J-Link 适配 | ⚠️ 脚本生成与单测已覆盖（`interface/jlink.cfg`），未接实物 |

## 已知限制

- 仅支持 STM32F103 低/中/大容量型号（DEV_ID `0x412/0x410/0x414`）；其它系列会明确提示不支持。
- 图形化引脚配置仅覆盖 GPIO 引脚模式/速度/初始电平/标签与代码生成（LQFP48 C 系列、LQFP64 R 系列），**不含**时钟树、外设（USART/I2C/SPI/TIM/ADC 等）初始化、AFIO 重映射与外部中断 EXTI 配置；这些仍需在代码中手工补充；可导入 CubeMX 生成的工程目录。
- 构建为全量编译（无增量编译），几十个文件的小工程为秒级。
- 代码补全基于工程头文件文本解析（函数、宏、类型、枚举、extern 变量）和 C 关键字/片段，不提供 `.`/`->` 成员补全或基于类型的语义推断；实时检查是对当前 C/C++ 文件执行 GCC `-fsyntax-only` 的整文件检查（约 0.55 s 防抖），只做语法/语义检查，不参与链接，最终结论仍以“构建”为准。
- AI 助手仅支持 OpenAI 兼容的 `chat/completions`（Bearer + SSE/JSON），不读取系统 HTTP 代理设置、不展示 `reasoning_content` 思考过程；对话记录只在内存中不持久化；插入代码需手动确认，不会自动改动工程文件；需要用户自备 API Key（本机 Ollama 等 localhost 服务除外）。
- 内存布局的自定义 IROM/IRAM 只在 **Flash 模式**生效：SRAM 模式固定使用芯片默认 RAM 布局；IROM 起始地址≠芯片 Flash 基址时只给出 `SCB->VTOR` 设置提示，不会自动修改工程源码（需自行在 `SystemInit`/`main` 开头重定位向量表）；保存工程或以“工程选项”保存时会以界面/`.mkproj` 中的布局**覆盖** Flash 链接脚本的 `FLASH`/`RAM` 区域与 `_estack`（手工改过的 `.ld` 会被还原为配置值）；SRAM 链接脚本不会被改写。
- 安装目录含中文路径时，GNU ld 无法直接读取库文件，本软件内部用纯 ASCII 的 NTFS junction 库视图绕过（见 `docs/decisions.md` D-01），用户无需处理。

## 许可证

本项目源码以 [MIT License](LICENSE) 开源。`resources/`、`samples/` 与 `tests/fixtures/` 中随附的 CMSIS 与 STM32F10x 标准外设库源码为第三方代码，仍遵循其文件头部的上游授权声明，不因本项目许可证而重新授权。
