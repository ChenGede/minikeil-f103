# MiniKeil-F103 测试报告

- 版本：0.1.0
- 日期：2026-12-21（2026-12-23 增补图形化引脚配置 D-16、合并回正式版 D-17、AI 助手 D-18、内存布局 IROM/IRAM D-19）
- 环境：Windows（win32 x64）、Node 22、Electron 45.8.2、xPack GNU Arm GCC 15.2.1（`stm32编译器软件案例/.tools/gcc`）、xPack OpenOCD 0.12.0（`stm32编译器软件案例/.tools/xpack-openocd`）
- **硬件**：ST-Link V2（`STLINK V2J37S7`，SWD @ 950 kHz）+ STM32F103C8T6 最小系统板（已连接，2026-12-21 实测）

结论速览：

| 范围 | 结果 |
| --- | --- |
| 类型检查 `npm run typecheck` | ✅ 通过 |
| 单元 + 集成（真实 gcc + mock OpenOCD + 内置工具链独立构建 + StdPeriph/Keil 导入构建 + 类型补全/实时检查 + 图形化引脚配置 + AI 助手配置/客户端/提示词 + 内存布局）`npm test` | ✅ 20 个文件 132 项全部通过（约 6 s，含 2026-12-23 新增的 `memoryLayout.test.ts` 13 项、`tests/integration/memoryLayout.test.ts` 2 项、`llmConfig.test.ts` 4 项、`llmClient.test.ts` 8 项、`llmPrompt.test.ts` 6 项，以及此前 `pinConfig.test.ts` 9 项、`pinout.test.ts` 2 项、`cSymbols.test.ts` 5 项、`lint.test.ts` 4 项、`uvprojxImport.test.ts` 11 项、`uvprojx.test.ts` 2 项；`imageCheck.test.ts`/`projectStore.test.ts` 各增至 10 项） |
| 生产构建 `npm run build` | ✅ 通过（主进程/preload/渲染层 `out/`） |
| 硬件在环 `npm run test:hw` | ✅ **6 项全部通过**（10.4 s，见 §3） |
| Electron 界面冒烟（CDP） | ✅ 见 §4（构建、双模式、诊断跳转、下载错误提示均已验证） |
| 打包（electron-builder 26.18.0） | ✅ 见 §2.1：`dist/win-unpacked/MiniKeil-F103.exe`（662 MB，内置工具链）已从任意工作目录启动实测，打开示例后用内置 GCC 编译、内置 OpenOCD 探测均成功；`dist/MiniKeil-F103-0.1.0-setup.exe` 已生成，安装流程未执行。2026-12-23 合并 D-14~D-18 后重新打包：`MiniKeil-F103-0.1.0-setup.exe` 194,338,325 字节、`win-unpacked.zip` 约 244.7 MB，打包版 CDP 实测 AI 助手通过；D-19 内存布局后再次重新打包：`MiniKeil-F103-0.1.0-setup.exe` 194,341,941 字节、`win-unpacked.zip` 256,606,062 字节（3576 项，CRC 校验通过），打包版 CDP 实测内存布局界面、链接脚本改写、自定义布局构建与恢复默认均通过 |

---

## 1. 自动化测试（不需要硬件）

命令：`npm test`（vitest，`tests/unit` + `tests/integration`）

| 文件 | 项数 | 覆盖要点 |
| --- | --- | --- |
| `tests/unit/imageCheck.test.ts` | 10 | SRAM 布局检查：LMA/VMA 越界、超 20 KiB 报 `E_SRAM_OVERFLOW`（含需要/可用字节）、初始 SP 非法（≤base、>limit、未 4 字节对齐）、Reset 向量 Thumb 位与范围；Flash 映像检查，以及传入自定义 `memory` 时按配置的 IROM 区域（`origin..origin+size`）校验镜像范围 |
| `tests/unit/deviceDb.test.ts` | 4 | 型号解析（`stm32f103c8t6`→`STM32F103C8`）、低/中/大容量 DEV_ID 档位、`resolveByDevId(0x410, 64)` → C8、容量不匹配时回退该档最小型号 |
| `tests/unit/diagnostics.test.ts` | 6 | gcc `file:line:col: error/warning`、工具级错误、ld `undefined reference`/`multiple definition`/`region overflowed`/`will not fit`/`cannot find -l`/脚本打开失败/`relocation truncated` |
| `tests/unit/scripts.test.ts` | 13 | `session.tcl` 结构（首行 adapter speed、正斜杠路径）、`interface/stlink.cfg` 与 `interface/jlink.cfg`、`-l/-s/-f` 参数装配、ASCII 文件名清洗、SRAM 命令含 `dump_image` 且**不含 `verify_image`**（避免 work area 覆盖，D-11）与 Flash 操作（含 bootpins 分支、关闭校验分支）、`firstMismatch` |
| `tests/unit/projectStore.test.ts` | 10 | `.mkproj` zod 校验（含可选 `memory{flash,ram}` 合法接受与越界/非法拒绝）、路径越界拒绝、`importCubeProject` 收集源文件/include/ld、芯片猜测、输出名推断、默认 flags |
| `tests/integration/download-mock.test.ts` | 15 | **mock OpenOCD**（注入 fake runner 读取实际生成的 tcl 并写假日志）：Flash `program … verify reset exit` + 纯 ASCII 暂存副本 + `Verified OK` 强制；校验失败/缺失 `Verified OK` → `E_VERIFY_MISMATCH`；`open failed` 中文提示；缺 openocd → `E_PROBE_NOT_FOUND`；无镜像不启动 OpenOCD；SRAM `load_image` + `dump_image` 回读比对成功 / 回读不一致（报偏移与字节）/ 回读文件缺失 → `E_VERIFY_MISMATCH` / 关闭校验不生成 dump；`mww VTOR`、`reg sp/reg pc`、`resume`、无 `program`/`flash` 断言；超容量与 Flash 布局映像在**启动 OpenOCD 之前**被拒绝；bootpins 模式 `reset run`；`probeTarget` 由日志识别 C8 与错误映射 |
| `tests/integration/build.test.ts` | 4 | **真实 `arm-none-eabi-gcc`**（复制示例工程到临时目录）：Flash 端到端（产物 elf/hex/bin/map、manifest、Flash 64K/RAM 20K、initialSp=0x20005000、Thumb 位、新鲜度）；SRAM 端到端（所有段落在 `[0x20000000,0x20005000]`、Reset 在 RAM、两套产物互不覆盖）；注入语法错误 → 构建失败并定位到 `Core/Src/main.c` 行号；源文件 mtime 改动后新鲜度失效并指出文件 |
| `tests/integration/stdperiph.test.ts` | 3 | **StdPeriph 模板工程**（复制 `resources/templates/stm32f103-stdperiph` 渲染占位符后加载）：工程文件包含 `USE_STDPERIPH_DRIVER`/`STM32F10X_MD` 与正确 include；真实 GCC 构建 Flash（0 错误 0 警告，Flash 1772 B / RAM 1576 B、initialSp=0x20005000、Thumb 位）与 SRAM（所有段位于 `[0x20000000, 0x20005000]`、Reset 在 RAM） |
| `tests/unit/cSymbols.test.ts` | 5 | 头文件符号解析：对象/函数宏与防重宏跳过、函数原型与 `static inline` 参数片段、typedef/struct/enum/枚举值、extern 变量、控制关键字与结构体字段不误报、真实 StdPeriph `stm32f10x_gpio.h`（`GPIO_Init` 片段/`GPIO_SetBits`/`GPIO_Pin_12`/`GPIO_InitTypeDef`） |
| `tests/integration/lint.test.ts` | 4 | 真实 GCC `-fsyntax-only` 实时检查：仅 C/C++ 文件、干净模板 0 错误且磁盘未改、注入 `int value = ;` 报 `Core/Src/main.c` 正确行号且不残留 `.lint` 路径、AbortSignal 取消返回 cancelled 且无诊断 |
| `tests/unit/pinConfig.test.ts` | 9 | LQFP48/LQFP64 引脚表（48/64 脚、37/51 GPIO、PB12/PD2/BOOT0 定位）、器件→封装映射、`normalizePinSettings` 清洗、StdPeriph 代码生成（时钟并集、PA0/4/9/PB12 顺序、模式/速度/初始电平/标签宏）、LQFP64 引脚、寄存器版半字节（PA5 推挽 50 MHz 低电平 `0x00300000`、PA9 复用开漏 10 MHz `0x000000D0`、PB12 上拉 `0x00080000` + BSRR）、PA13 SWD 警告/保留 SWDIO 不警告、PC13/PD0 警告、AF 重映射警告、不支持封装/不存在引脚/非法标签/关键字/重复标签/空配置报错 |
| `tests/integration/pinout.test.ts` | 2 | 生成 `pin_config.c/.h` 后在 **StdPeriph 模板工程**（Flash 与 SRAM）与 **最小 CMSIS 模板工程**（寄存器版 Flash）中用内置 GCC 真实编译链接通过，`build/*/obj/pin_config.c.o` 非空 |
| `tests/unit/llmConfig.test.ts` | 4 | 大模型配置：默认值与 trim、温度 0–2 / maxTokens 16–8192 夹取、非法 preset/NaN 忽略；`maskApiKey`（空/短/长）与 `toPublicLlmConfig` 不含原始 Key；地址协议/模型名校验；远程缺 Key 拒绝、localhost/127.0.0.1 本机免 Key |
| `tests/unit/llmClient.test.ts` | 8 | `chatCompletionsUrl`（补 `/chat/completions`、已完整地址不变、非法协议报错）；注入 `fetchImpl` 模拟 SSE：跨字节块拆分的 `data:` 行缓冲、注释行忽略、`delta.content` 增量与 `finish_reason`、请求 URL/Authorization/body（model/stream/temperature/max_tokens）；非流式 JSON 回退；无 `[DONE]` 也能收尾；401/404/429 映射 `E_LLM_AUTH`/`E_LLM_HTTP` 并带服务端消息；网络错误、超时（30 ms）、外部 Abort 取消；远程缺 Key 不发请求、本机免 Key 放行；非法 JSON 与空响应报 `E_LLM_BAD_RESPONSE` |
| `tests/unit/llmPrompt.test.ts` | 6 | `truncateMiddle` 保留首尾；上下文包含工程/芯片/当前文件/仅 error-warning 诊断/构建输出、忽略 note；无上下文不追加段落；诊断最多 15 条并提示省略条数、超长文件截断；历史仅保留最近 12 条并过滤空白；连续同角色消息合并为一条 user |
| `tests/unit/memoryLayout.test.ts` | 13 | 默认布局与 hex/KB 格式化、表单解析（地址 8 位 hex、大小可带 K/KB/KiB 与小数）；`validateMemoryLayout` 越界/低于基址/未对齐/非正/非 4 字节倍数、C8 64K 与 CB 128K 容量；`vtorWarning` 默认无警告、IROM 偏移含 `SCB->VTOR = 0x08004000`、非 0x200 对齐提示；`.ld` 解析与 `patchLinkerScriptText`（偏移布局改写、重复应用幂等、恢复默认还原模板、缺区域报错、缺 `_estack` 警告、`end of RAM (N KiB)` 注释）；`applyMemoryLayoutToLinkerScript` 磁盘改写；`.mkproj` `memory` 校验 |
| `tests/integration/memoryLayout.test.ts` | 2 | 最小模板基线默认布局（64K/20K，SP `0x20005000`）；应用 `IROM 0x08004000/32K + IRAM 0x20001000/12K` 后 `configHash` 过期、真实 GCC Flash 构建成功（`flashTotal 32768`、`ramTotal 12288`、初始 SP `0x20004000`、Reset/入口位于 IROM、加载 LMA `0x08004000`、RAM 段在 `[0x20001000, 0x20004000]`），SRAM 模式仍 20K/`0x20005000`；无效布局（Flash 128K 超 C8）在编译前被拒（`E_BUILD_FAILED`、错误含“内存布局无效”与“超出芯片物理空间”） |
| **合计** | **132** | 全部通过（`Test Files 20 passed (20)`, `Tests 132 passed (132)`）；`tests/integration/bundled.test.ts` 验证仅用项目 `.tools` 的裁剪版 GCC 能独立构建 Flash/SRAM（D-12）；`stdperiph.test.ts` 验证 StdPeriph 模板可编译（D-13）；`uvprojxImport.test.ts`（11 项）验证 Keil IROM/IRAM 继承、链接脚本改写、VTOR 备注与无效布局回退默认 |

注：集成测试使用工作区自带工具链自动探测，未修改 `stm32编译器软件案例/` 下任何文件。

## 2. 类型检查与生产构建

- `npm run typecheck`：两个 tsc 工程（node / web）均 0 错误。
- `npm run build`：electron-vite 打包成功；渲染层主 chunk 约 8 MB（含 Monaco 核心与语言数据，属预期）。

### 2.1 打包验证（electron-builder）

- 配置：`electron-builder.yml`（`electronDist` 复用本地 Electron，`extraResources` 带 `templates` 与 `samples`，`files` 含 `out/**`、`package.json`、`node_modules/zod/**`）。
- `npx electron-builder --win --dir`（`--dir` 前先 `npm run build`）：成功生成 `dist/win-unpacked/`（411 MB），`resources/` 下含 `app.asar`、`templates/stm32f103-min`、`samples/stm32-pc13`。
- **打包版实测**（启动 `dist/win-unpacked/MiniKeil-F103.exe --disable-gpu --no-sandbox --remote-debugging-port=9222`，经 CDP 验证）：
  - 首次（未接板、修复 SRAM 校验前）：欢迎页渲染，工具链三项全绿（自动探测到工作区 `.tools` 下的 gcc 15.2.1 与 OpenOCD 0.12.0，无 `problems`）；`project.openDemo()` 从 `resources/samples` 复制示例成功；`build.build('flash')` 成功（920 B Flash / 1576 B RAM / 0 错误）；`build.build('sram')` 成功；`download.probe()` 返回 `ok=false, errorCode=E_TARGET_NOT_CONNECTED`（未接探针，预期）。
  - 重新打包（含 D-11 修复）后接板实测：`download.probe()` → `ok=true`；`build.build('flash')` + `download.start('flash')` → `ok=true, verified=true`（“Flash 编程并校验通过，目标已复位运行”）；`build.build('sram')` + `download.start('sram')` → `ok=true, verified=true, bytesWritten=932`（“映像已载入 SRAM，向量表已重映射，程序正在运行（未写入 Flash）”）。
- **D-12 内置工具链定稿后**（`dist-b` → 换入 `dist`）：`win-unpacked/resources/.tools/` 内置裁剪版 GCC（242 MB）与 OpenOCD（10 MB）；从 `C:\Windows` 工作目录启动，欢迎页三条路径分别为 `...\resources\.tools\gcc\bin`、`...\resources\.tools\xpack-openocd\bin\openocd.exe`、`...\resources\.tools\xpack-openocd\openocd\scripts`；打开示例后 `build.build('flash')` → 920 B / 1576 B、`build.build('sram')` → 2504 B，均 0 错误；`download.probe()` → `ok=true`。
- `npx electron-builder --win nsis`（设置 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`）：下载 7zip/nsis/nsis-resources 后成功生成 `dist/MiniKeil-F103-0.1.0-setup.exe`（186 MB）及 `.blockmap`。**未执行安装程序本身**，安装/卸载/快捷方式行为待验证。
- 说明：打包未配置代码签名与自定义图标（使用 Electron 默认图标），SmartScreen 可能提示未知发布者。
- 本沙箱的 safe-delete 守卫曾拦截 `npm run dist` 中 Vite 清空 `out/renderer/assets` 与 electron-builder 清空旧 `dist/win-unpacked`（单次 >50 个文件）；改为先 `npm run build`、将旧 `win-unpacked` 改名后直接运行 electron-builder 完成验证。普通终端不受此限制。

## 3. 硬件在环测试（`npm run test:hw`）——真板通过

文件：`tests/hw/hardware.test.ts`；硬件：ST-Link V2（`V2J37S7`。目标电压 3.24 V，SWD 实际时钟 950 kHz）+ STM32F103C8T6（Blue Pill 类最小系统板，PC13 LED 低电平点亮）。

**结果：`Test Files 1 passed (1)`，`Tests 6 passed (6)`，总耗时 10.4 s（2026-12-21）。**

| 编号 | 内容 | 结果 |
| --- | --- | --- |
| HW-01 | 定位 gcc 与 OpenOCD，确认 `target/stm32f1x.cfg` 存在，gcc `--version` 可执行 | ✅ 通过（22 ms） |
| HW-02 | 探测：DPIDR 格式正确、DEV_ID ∈ {0x410, 0x412, 0x414}、Flash 容量 >0、匹配型号 | ✅ 通过（368 ms）：`SWD DPIDR 0x1ba01477`、`device id 0x20036410`（DEV_ID `0x410`，中容量）、`flash size 64 KiB` → `STM32F103C8` |
| HW-03 | 用真实 gcc 构建示例工程 Flash + SRAM 产物并做镜像断言 | ✅ 通过（1.2 s） |
| HW-04 | Flash 下载：`ok`、`verified`、日志含 `Verified OK` 且无 `Error` 行、写入字节 >0 | ✅ 通过（860 ms）：`program pc13.elf verify reset exit`，`** Verified OK **` |
| HW-05 | SRAM 下载（debugger 引导）：`ok`、`verified`、无 `Error`、日志无 `program`/Flash 写操作；**另起 OpenOCD 会话 `halt` 后回读 0x20000000 前 256 字节与映像一致**；再用 `arm-none-eabi-nm` 找到示例固件的 `s_ms_ticks`（0x200003c0），间隔 600 ms 两次暂停读取，计数从 t1 增长到 t2（证明 CPU 确实在从 SRAM 执行固件，而不只是数据写进去了） | ✅ 通过（1.9 s） |
| HW-06 | 两次 Flash 全片 dump（0x08000000 起 64 KiB，`dump_image`）夹着一次 SRAM 下载，比对两次 dump 完全一致（证明 SRAM 下载不动 Flash） | ✅ 通过（5.3 s） |

### 3.1 真板暴露并修复的问题（重要）

首次真板运行时 HW-05/HW-06 失败：`verify_image … 0x20000000 bin` 报 `checksum mismatch` 并回读到的全是旧 RAM 内容。排查确认根因：

- `stm32f1x.cfg` 把目标 work area 配置为 `0x20000000`、大小 `0x1000`（`stm32f1x.cpu configure -work-area-phys 0x20000000 -work-area-size 0x1000`）；
- OpenOCD 的 `verify_image` 采用 CRC 算法：把校验代码下载到 work area 运行，再与文件对比。对 SRAM 映像来说，这会把刚写到 `0x20000000` 的向量表/代码覆盖掉，于是校验必然失败，**即使跳过校验也会破坏映像**；
- 修复：SRAM 命令不再使用 `verify_image`，改为在 `resume` 之前 `dump_image <temp>/readback.bin 0x20000000 <size>`，由主进程把回读文件与暂存的 `.bin` 逐字节比对（`firstMismatch`），不一致时返回 `E_VERIFY_MISMATCH` 并给出首个差异偏移与字节（见 `docs/decisions.md` D-11）。

同时验证了规划风险 R11：**`mww 0xE000ED08 0x20000000`、`reg sp 0x20005000`、`reg pc 0x20000xxx`（含 Thumb 位）、`resume` 在 OpenOCD 0.12.0 + STM32F103 上均被接受且有效**——固件从 SRAM 正常运行，下载后 `init; halt` 重新接入时整幅 932 字节映像（含向量表）保持完好，SysTick 计数持续递增。

真板测试可用环境变量调整：`MINIKEIL_ADAPTER=jlink`（默认 `stlink`）、`MINIKEIL_ADAPTER_KHZ=400`（默认 1000；ST-Link 自动取最近档位 950 kHz）。

## 4. 界面冒烟测试（Electron + CDP）

通过 `scripts/cdp.mjs`（Chrome DevTools Protocol）驱动 `out/` 构建产物，逐项检查 DOM/截图：

| 用例 | 操作 | 结果 |
| --- | --- | --- |
| UI-01 首次启动 | 无工程启动 | ✅ 欢迎页渲染，GCC/OpenOCD/脚本目录三项均显示绿色与版本、路径 |
| UI-02 打开示例 | 欢迎页“打开示例工程” | ✅ 复制示例到 `%APPDATA%/minikeil-f103/demo/stm32-pc13`，工程树显示 Core/Src、Core/Startup |
| UI-03 编辑器 | 双击 `main.c` | ✅ Monaco 打开，C 语法高亮，标签页出现 |
| UI-04 Flash 构建 | 点“构建” | ✅ 输出面板显示编译/链接日志；状态栏 `Flash 920 B / 1.40% · RAM 1576 B / 7.70%`；生成 `build/flash/pc13.elf|hex|bin|map|manifest.json` |
| UI-05 切换 SRAM | 点击 Flash/SRAM 开关 → 构建 | ✅ 生成 `build/sram/` 产物与独立 manifest，两套产物共存 |
| UI-06 诊断与跳转 | 在 `uart.c` 注入 `int broken = ;` 后构建 | ✅ 构建失败；问题页显示 1 error + 1 warning；点击错误条目跳到 `uart.c` 第 34 行，编辑器显示波浪线；错误计数胶囊变红 |
| UI-07 恢复源码 | 还原 `uart.c` 后重新构建 | ✅ 构建恢复成功 |
| UI-08 未接探针下载 | 未接探针时点“下载” | ✅ 下载日志页显示 OpenOCD 会话与 `Error: open failed`；输出中文建议（检查 ST-Link/USB/SWD 接线）；弹出错误提示；不崩溃、不误报成功 |
| UI-08b 真板下载（API 级） | 打包版中打开示例 → 构建 → 下载 | ✅ 见 §2.1 与 §3；`download.sram`/`download.flash` 经由与界面相同的 `controller.startDownload` 路径返回 `ok=true, verified=true`（界面按钮点击级真板验证待做） |
| UI-09 工具链未就绪/其它对话框 | 新建工程、工程选项、关于 | ⚠️ 仅代码审查与单元测试覆盖（路径/存储逻辑），未做完整点击级冒烟 |
| UI-10 AI 助手（D-18，模拟服务 + CDP） | 打开示例→打开 `main.c`→工具栏“✦ AI 助手”→⚙ 设置 | ✅ 面板打开并显示模型徽标与上下文标签；首次未配置 Key 时显示提示条。设置对话框选“自定义”，填 `http://127.0.0.1:18080/v1`、`mock-coder`、Key、温度 0.2、maxTokens 512 → “测试连接”显示 `✓ 连接成功（68 ms）：ok` → 保存后模型徽标变为 `mock-coder`，`getConfig()` 返回 `apiKeyHint="sk-••••3456"`，原始 Key 不在界面 DOM 中 |
| UI-11 AI 流式回复与代码插入 | 输入“帮我写一段点灯代码”→ 发送 | ✅ 生成中按钮变“停止”且内容增量出现；完成后渲染 1 个 ```` ```c ```` 代码块（“插入编辑器/复制”按钮）；模拟服务收到的 system 含【当前工程上下文】、工程 `stm32-pc13`、芯片 `STM32F103C8`、`Core/Src/main.c` 与 temperature 0.2/max_tokens 512；“插入编辑器”插入到光标处，点击保存后 `Core/Src/main.c` 磁盘内容包含 `mock_led_toggle` |
| UI-12 AI 错误/停止/历史/清空 | 切换模型 `error-auth` / `slow` / `mock-coder` | ✅ `error-auth` 返回红色错误气泡“鉴权失败（HTTP 401）：Mock: invalid API key”并弹错误提示；`slow` 生成中点“停止”后显示“AI 助手 · 已停止 / 已停止生成”且按钮恢复“发送”；后续正常对话携带历史（system/user/assistant/user）；“清空对话”后消息清空回到空状态；`⌫`/`×` 与上下文复选框状态正确 |
| UI-13 内存布局（D-19，打包版 CDP） | 打开示例 → ⚙ 工程选项 | ✅ 字段回显 `0x08000000/64/0x20000000/20`，工具条显示芯片物理范围；IROM 大小改 `128` 立即出现 `.mem-error`（超 64 KiB），点保存对话框保持打开、`.mkproj` 与 `.ld` 未变；改 `IROM 0x08004000/32` 出现 `SCB->VTOR = 0x08004000` 警告；保存后 `.mkproj` 含 `memory.flash{origin:134234112,size:32768}`、Flash `.ld` 为 `FLASH (rx) : ORIGIN = 0x08004000, LENGTH = 32K`（SRAM `.ld` 不变）；重开选项回显一致；清理构建成功且输出含“内存布局：IROM 0x08004000 / 32 KiB…”与 VTOR 提示，`FLASH: 920 B 32 KB`、`程序大小 Flash 920 B / 32768 B`，ELF `.isr_vector` 在 `0x08004000`、入口 `0x080042c9`；IRAM 改 `0x20001000/12` 后 `_estack = 0x20004000`、`RAM 12 KB`、镜像首字 `00 40 00 20`（初始 SP `0x20004000`）、入口 `0x080002c9`；“恢复芯片默认”保存后 `.mkproj` 与 `.ld` 还原，SRAM 模式构建 `RAM 20480 B` 仍为默认 20 KB |

## 5. 未验证项与后续动作

| 项目 | 状态 | 验证方法 |
| --- | --- | --- |
| Flash 真板下载 + 校验 + 复位后程序运行 | ✅ HW-04 通过（`Verified OK`）；界面按钮点击级下载待补测 | `dist/win-unpacked/MiniKeil-F103.exe` 中 F8 下载，观察 PC13 LED 点亮、USART1 输出 `nihao` |
| SRAM 真板下载 + 调试器引导运行 | ✅ HW-05/HW-06 通过（固件确在 SRAM 运行、Flash 未被改动）；界面按钮级待补测 | 同上，切换 SRAM 模式后下载 |
| J-Link 适配 | 未接实物 | 工程选项切 J-Link 后探测；`interface/jlink.cfg` 生成已单测 |
| BOOT 引脚引导模式 | 未接实物 | 工程选项 SRAM 引导改 `bootpins`，BOOT0=1/BOOT1=1 复位 |
| NSIS 安装包安装/卸载 | 安装包已生成，未执行安装 | 运行 `dist/MiniKeil-F103-0.1.0-setup.exe` 后验证开始菜单快捷方式、卸载与工具链探测（`process.resourcesPath`） |
| 新建工程 / 导入 Cube 工程 的 UI 流程 | 仅逻辑单测 | 界面点击验证 |
| STM32F103CB / 大容量型号 | 仅设备库单测 | 有硬件时验证 128K Flash 链接脚本 |

## 6. 复现步骤

```bash
cd minikeil-f103
npm run typecheck
npm test
npm run build
# 可选：真板测试（需 ST-Link + STM32F103C8T6）
npm run test:hw
# 可选：界面冒烟
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe . --disable-gpu --remote-debugging-port=9222
node scripts/cdp.mjs eval "document.title"
```
