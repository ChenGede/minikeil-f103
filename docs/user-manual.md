# MiniKeil-F103 用户手册

适用版本：0.1.0（Windows x64）· 目标芯片：STM32F103 低/中/大容量（重点适配 STM32F103C8T6 / CB）

---

## 1. 安装与启动

**开发环境直接运行**（本仓库方式）：

```bash
cd minikeil-f103
npm install
npm run build
# 注意：若终端里已设置 ELECTRON_RUN_AS_NODE（本工作区 shell 默认有），需先清除
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe . --disable-gpu
```

**打包版**（已产出，位于 `minikeil-f103/dist/`）：

- 免安装：`dist/win-unpacked/MiniKeil-F103.exe`（约 660 MB，含内置工具链；已实测从任意工作目录启动均可自动识别内置 GCC/OpenOCD、打开示例并构建）；
- 安装包：`dist/MiniKeil-F103-0.1.0-setup.exe`（约 186 MB，NSIS，未签名；安装流程未实际执行验证）。

> 打包版**自带 GCC 15.2.1 与 OpenOCD 0.12.0**（位于 `resources/.tools/`，另含 `templates`、`samples`），整个 `win-unpacked` 目录或安装后的目录可直接拷到其它 Windows x64 电脑独立使用，不再需要工作区与 `stm32编译器软件案例` 文件夹。

重新打包：先 `npm run build`，再执行 `npx electron-builder --win --dir`（仅目录）或 `npx electron-builder --win nsis`（安装包）。若下载 NSIS 组件失败，可设置 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。`npm run dist` / `npm run dist:setup` 会先重新构建再调用 electron-builder。

## 2. 工具链

软件需要两套工具（**打包版已内置**，无需另装、无需加入 PATH）：

| 工具 | 用途 | 自动探测位置 |
| --- | --- | --- |
| `arm-none-eabi-gcc`（xPack / GNU Arm） | 编译、链接、objcopy、readelf | 设置覆盖 → 环境变量 `STM32_GCC_BIN` → PATH → `<程序目录>/resources/.tools/gcc/bin`（源码模式为 `minikeil-f103/.tools/gcc/bin`）→ 工作区及上级目录下的 `.tools/gcc/bin`（含 `stm32编译器软件案例/.tools/gcc/bin`） |
| `openocd` + scripts（含 `target/stm32f1x.cfg`） | 探测、Flash/SRAM 下载 | 设置覆盖 → 环境变量 `OPENOCD_BIN` → PATH → `<程序目录>/resources/.tools/xpack-openocd/bin`（源码模式 `.tools/xpack-openocd/bin`）→ 工作区及上级目录下的同名目录 |

打开软件即自动识别，状态栏右侧两个圆点/版本号变绿即就绪；欢迎页会列出具体路径与问题原因。正常使用内置工具链时，三项路径应指向 `...\resources\.tools\...`。

**手动指定**（工具装在其它盘/其它目录时）：在 **欢迎页 → 工具链状态** 里点 GCC 一行的 **选择…**，选中 `arm-none-eabi-gcc.exe` 所在的 `bin` 目录；点 OpenOCD 一行的 **选择…**，选中 `openocd.exe`（脚本目录会自动在同级/上级的 `openocd/scripts`、`share/openocd/scripts` 中查找）。选择结果写入 `%APPDATA%\minikeil-f103\config.json` 并立即重新检测，可用 **重新检测** 刷新。

也可以直接设置用户环境变量 `STM32_GCC_BIN`、`OPENOCD_BIN` 后重启，或编辑 `config.json`：

```json
{
  "defaultMode": "flash",
  "recentProjects": [],
  "gccBinDir": "D:/tools/xpack-arm-none-eabi-gcc/bin",
  "openocdExe": "D:/tools/xpack-openocd/bin/openocd.exe",
  "openocdScriptsDir": "D:/tools/xpack-openocd/openocd/scripts"
}
```

优先级：欢迎页/设置里选择的值 > 环境变量 > PATH > 内置工具链 > 工作区 `.tools`。

> 说明：即便路径含中文（如本工作区），链接也能正常工作——软件内部会自动建立纯 ASCII 的库视图（见 `docs/decisions.md` D-01），无需用户操作。

## 3. 工程

### 3.1 新建工程
菜单 **文件 → 新建工程…**（Ctrl+N）：填工程名、选父目录、选芯片（STM32F103C8 / CB）、选**工程模板**。提供两种模板：

| 模板 | 适用场景 | 生成内容 |
| --- | --- | --- |
| **STM32F10x 标准外设库 V3.5.0（StdPeriph）**（默认） | 习惯 Keil 标准库写法（`GPIO_Init`、`RCC_APB2PeriphClockCmd`、`USART_Init` 等） | `Core/`（`main.c`、`uart.c`、`stm32f10x_it.c`、`system_stm32f10x.c`、`startup_stm32f10x_md.s`）、`Libraries/STM32F10x_StdPeriph_Driver/{inc,src}`（全部外设驱动）、`Libraries/CMSIS/CM3/...`；预定义 `USE_STDPERIPH_DRIVER`、`STM32F10X_MD`；工程已加入 GPIO/RCC/USART/misc 四个驱动源文件 |
| **最小寄存器模板（CMSIS，无外设库）** | 直接写寄存器、追求最小体积 | `Core/`（`main.c`、`uart.c`、`system_stm32f1xx.c`、`startup_stm32f103xb.s`）、`Drivers/CMSIS/...`（STM32F1xx 设备头文件）；预定义 `STM32F103xB` |

两者的公共部分：

```text
<父目录>/<工程名>/
├─ <工程名>.mkproj          # 工程文件（JSON，可提交 Git）
├─ STM32F103C8_FLASH.ld     # Flash 链接脚本（CB 自动把 64K 改为 128K）
└─ STM32F103C8_SRAM.ld      # SRAM 链接脚本（全部段落 RAM 0x20000000，20K）
```

两个模板的 `main.c` 都默认点亮板载 PC13 LED（低电平点亮，若板子是高电平点亮可在工程选项宏里加 `PC13_ACTIVE_HIGH=1`），并通过 USART1（PA9/PA10，115200 8N1）每秒打印 `nihao`，可直接编译烧录验证板子。StdPeriph 模板默认由 `SystemInit()` 把时钟配到 72 MHz（8 MHz 外部晶振），SysTick 提供 1 ms 节拍；可用 `GPIO_*`、`USART_*` 等标准库 API 继续扩展，需要其它外设（TIM、ADC、SPI 等）时用 **添加文件** 把 `Libraries/STM32F10x_StdPeriph_Driver/src/` 下对应 `.c` 加入工程，并在 `Core/Inc/stm32f10x_conf.h` 里确认对应头文件已包含（模板默认已全部包含）。

> 说明：StdPeriph 模板只适用于中容量器件 C8/CB（均为 MD）；旧库代码在 GCC 15 下的 `core_cm3.c` 内联汇编已做兼容修正（见 `docs/decisions.md` D-13）。

### 3.2 打开 / 示例 / 导入
- **打开工程…**（Ctrl+O）选 `.mkproj`；最近打开的工程在文件菜单里可一键重开。
- **直接打开 Keil 工程**：在“打开工程”对话框里选择 Keil MDK 5 的 `.uvprojx`（或旧版 `.uvproj`），软件会在工程根目录生成同名 `.mkproj` 与 `.minikeil/` 兼容文件并打开；原 Keil 工程文件、启动文件、源码都不会被修改。详见 `docs/keil-uvprojx-import.md`。
- **打开示例工程（stm32-pc13）**：把内置示例复制到 `%APPDATA%\minikeil-f103\demo\stm32-pc13` 后打开，可随意修改，不影响安装内容。
- **导入 Cube 工程目录…**：选一个 CubeMX 生成的工程目录（如 `stm32-pc13`），自动收集 `.c/.s`、include 目录、`*.ld`，猜测芯片型号并生成 `.mkproj`；跳过 `build/`、`Drivers/` 等目录。导入后请检查“工程选项”的芯片与链接脚本。

### 3.3 工程选项
**工程 → 工程选项…**（或工具栏齿轮按钮）：芯片型号、包含目录、预定义宏、C 编译选项、链接选项、Flash/SRAM 链接脚本、输出名、下载（探针 ST-Link/J-Link、SWD 速率 kHz、SRAM 引导方式、下载前自动构建），以及 **内存布局（IROM / IRAM，Flash 模式）**。保存后工程文件立即更新；相关产物会被判定过期并在下次下载时自动重建。

**内存布局（IROM / IRAM）**：在“内存布局”区块填写代码区（IROM）与变量区（IRAM）的起始地址（十六进制，如 `0x08004000`）与大小（KB，如 `32` 或 `32K`）。区块上方显示当前芯片的物理范围；输入未对齐、超出物理范围或非正数时下方立即红字报错，且“保存”会被拦截：

- 保存后 `.mkproj` 写入 `memory` 字段，同时改写 Flash 链接脚本的 `FLASH` / `RAM` 区域与 `_estack`（如 `FLASH (rx) : ORIGIN = 0x08004000, LENGTH = 32K`、`_estack = 0x20005000`）；SRAM 链接脚本不变；
- IROM 起始地址不是芯片 Flash 基址（`0x08000000`）时出现黄色警告，提醒在 `SystemInit`/`main` 开头设置 `SCB->VTOR = <起始地址>`（软件只提示、不改源码）；起始地址不是 `0x200` 倍数时另有对齐警告；
- 点 **恢复芯片默认** 可把四项恢复为芯片默认（Flash 基址 + 满容量、RAM 基址 + 满容量），再“保存”即还原链接脚本；
- 该配置只作用于 **Flash 模式**；SRAM 模式始终使用芯片默认 RAM 布局；构建输出开头会打印当前布局与 VTOR 提示，详见 [memory-layout.md](memory-layout.md)。

### 3.4 源文件管理
左侧工程树按分组显示；**工程 → 添加源文件…** 可多选追加 `.c/.s`；右键/菜单可移除当前文件（仅从工程移除，不删磁盘文件）。

### 3.5 图形化引脚配置（Pinout）

工具栏 **引脚配置** 或菜单 **视图 / 工程 → 图形化引脚配置**：

1. 中间显示芯片封装图（支持 LQFP48 的 C8/CB、LQFP64 的 R8/RB；其它封装给出提示）；颜色区分未配置/输出/输入/复用/模拟；
2. 点击引脚 → 右侧选择 **推挽/开漏输出、浮空/上拉/下拉输入、模拟输入、复用推挽/开漏、未配置（复位）**；输出/复用可选 2/10/50 MHz，输出可选初始电平；复用模式下可在“复用信号”里标注 `USART1_TX`、`I2C1_SCL` 等（选择即切到对应 AF_PP/AF_OD，带“需重映射”的仅标注）；
3. 可填 **引脚标签**（如 `BUZZER`、`LED`），生成 `BUZZER_PORT` / `BUZZER_PIN` 宏；标签需为合法 C 标识符且不重复，输入时就地提示；
4. 配置自动保存到 `.mkproj`（无需手动保存）；**预览代码** 只看生成结果；**生成代码并加入工程** 会写入 `Core/Inc/pin_config.h` 与 `Core/Src/pin_config.c`，并把 `pin_config.c` 加入 `Pin Config` 分组、必要时补 `Core/Inc` include；可用 **在编辑器中打开** 查看生成的头/源文件；
5. 之后在 `main()` 初始化阶段调用一次 `pin_config_init()`（`#include "pin_config.h"`）。StdPeriph 工程生成标准库调用，最小 CMSIS 模板生成寄存器级代码；**重新生成会覆盖 `pin_config.c/.h` 的手工修改**；
6. 特殊引脚（PA13/PA14 SWD、PA15/PB3/PB4 JTAG、PC13-15、PD0/PD1 晶振、PB2 BOOT1）会显示黄色提醒并写入生成警告；AFIO 重映射、关闭 JTAG、外设时钟/波特率等需自行处理。详见 `docs/pinout.md`。

### 3.6 AI 助手（调用大模型）

工具栏 **✦ AI 助手** 或菜单 **视图 → AI 助手** 打开右侧对话面板（再点一次关闭；面板开关状态会记住）。完整说明见 `docs/ai-assistant.md`。

1. **配置**：点击面板右上角 **⚙**（或菜单「视图 → AI 助手设置…」）：
   - **服务预设**：DeepSeek、通义千问（DashScope 兼容模式）、Moonshot(Kimi)、智谱 GLM、OpenAI、Ollama（本机）、自定义（OpenAI 兼容接口）；选预设会自动填 API 地址与推荐模型，可再手动改。
   - **API 地址** 一般以 `/v1` 结尾（程序自动补 `/chat/completions`）；**模型名称** 需与服务端一致；**API Key** 输入后保存，之后界面只显示掩码（如 `sk-••••3456`），留空保持原值，可勾选“清除已保存的 Key”。
   - **温度 / 最大输出 tokens** 可选（留空用模型默认）；填好后点 **测试连接**，成功会在下方显示耗时与模型回复，再点 **保存**。
   - API Key 只保存在本机用户目录 `config.json`（默认 `%APPDATA%\MiniKeil-F103\config.json`）的 `llm` 字段，不会写入工程文件，也不会显示在界面上。
2. **对话**：输入问题后 `Enter` 发送、`Shift+Enter` 换行；回答流式显示，生成中按钮变为 **停止**（保留已生成部分并标注“已停止生成”）。面板右上角 `⌫` 清空对话；`×` 关闭面板。输入框下方快捷按钮：**解释当前文件**、**排查潜在问题**（需先打开文件）、**分析构建错误**。
3. **上下文**：输入框下方“已附带：当前文件/工程名”复选框控制是否随请求附带工程名、芯片型号、当前打开文件（≤8000 字符，超出保留首尾并截断中间）、构建/实时诊断（仅错误/警告，最多 15 条）以及有诊断时的最近构建输出（末尾 60 行）；取消勾选后只发送对话历史。上下文只读，不会修改工程文件。
4. **用生成的代码**：回答中的 ```` ```c ```` 代码块右上角有 **插入编辑器**（插入到当前编辑器光标处，有选区则替换；若在引脚配置视图会自动切回代码视图）与 **复制**；插入后记得 `Ctrl+S` 保存并重新构建。
5. **离线演示**：没有 API Key 时可在终端运行 `node scripts/mock-llm-server.mjs`，在设置中选 **自定义**，API 地址填 `http://127.0.0.1:18080/v1`，模型填 `mock-coder`（localhost 免 Key），即可体验完整流程（模型 `slow` 演示停止、`error-auth` 演示 401 错误）。
6. **注意**：只支持 OpenAI 兼容的 `/chat/completions` 接口；不读取系统代理；对话记录仅保存在当前会话内存，重启或切换工程后清空；`deepseek-reasoner` 等推理模型只显示最终回答不显示思考过程。本软件不会在未点击“发送/测试连接”时发起任何网络请求。

## 4. 编辑

- 双击工程树文件或标签页切换；未保存文件标签带圆点，Ctrl+S 保存当前文件。
- 构建/下载前会自动保存所有已打开的脏文件。
- 构建后诊断同时出现在“问题”页与编辑器波浪线：点击问题跳到对应文件与行列。
- **代码自动补全**：输入字母后自动弹出候选，或按 `Ctrl+Space` 手动触发。候选包括工程头文件中的函数/宏/类型/结构体/枚举值/外部变量（如 `GPIO_Init`、`GPIO_InitTypeDef`、`GPIO_Pin_12`、`DEMO_MAX`），以及 C 关键字和常用代码片段（`for`、`if`、`switch`、`#include`、头文件防重复宏、`main`）。函数候选会带参数占位符，回车后插入 `GPIO_Init(GPIOx, GPIO_InitStruct)` 形式，`Tab` 在参数间跳转，`Esc` 关闭列表。补全符号来自工程目录（含 include 目录）内所有 `.h` 文件；修改头文件后保存即刷新。
- **输入时实时错误提示**：编辑 C/C++ 文件时，停止输入约 0.55 秒后自动用项目同款 GCC 参数执行 `-fsyntax-only` 检查**未保存内容**（内存缓冲镜像到 `build/<模式>/.lint/`，不会改动磁盘上的源码），错误/警告以红色/黄色波浪线标出，状态栏显示“实时检查 · N 错误 / M 警告”。点击状态栏的“实时检查 开/关”可随时开关（选择会记住）；关闭后不再弹出波浪线，状态栏按钮变为“实时检查 关”。该检查是语法/语义级（未声明标识符、缺少分号、类型不匹配等），与“构建”的完整编译链接互补；构建时会先清空实时标记，由构建诊断接管。
- 编辑器为 C/C++ 语法高亮 + 上述补全/实时检查，不含 Keil 的 ARMCC 私有语法扩展。

快捷键：`F7` 构建 · `Shift+F7` 重新构建 · `F8` 下载 · `Ctrl+S` 保存 · `Ctrl+O` 打开 · `Ctrl+N` 新建 · `Ctrl+Space` 触发补全 · `Tab` 接受补全/跳转参数占位符 · `Esc` 关闭补全。

## 5. 构建

工具栏 **构建（F7）**；**重新构建** = 清理后构建；**停止** 取消当前构建（杀进程树）。

- 当前模式由工具栏的 **Flash / SRAM** 开关或 下载 菜单决定；构建只产出当前模式的产物：

| 模式 | 产物目录 | 主要产物 | 附加宏 |
| --- | --- | --- | --- |
| Flash | `build/flash/` | `<name>.elf / .hex / .bin / .map / manifest.json` | — |
| SRAM | `build/sram/` | 同上 | `USER_VECT_TAB_ADDRESS`、`VECT_TAB_SRAM` |

- 底部“构建输出”显示 gcc/ld 原始输出与耗时、内存占用；“问题”页把错误/警告归类，错误数显示在底部栏红/黄胶囊。
- 状态栏显示 Flash/RAM 占用（如 `Flash 920 B / 1.40% · RAM 1576 B / 7.70%`），来自 `ld --print-memory-usage`。
- 构建失败时给出具体诊断，例如：

  | 现象 | 诊断 |
  | --- | --- |
  | `undefined reference to 'foo'` | 链接错误，定位到 `main.c:12` 调用处并提示 foo 未定义 |
  | `region 'FLASH' overflowed by 1234 bytes` | Flash 容量溢出，建议开 `-Os` 或裁剪代码 |
  | `cannot find -lxxx` / `cannot open linker script` | 库或链接脚本问题 |

## 6. 连接开发板与下载

### 6.1 接线（ST-Link V2 ↔ STM32F103C8T6）

| ST-Link | 目标板 |
| --- | --- |
| SWDIO | SWDIO / PA13 |
| SWCLK | SWCLK / PA14 |
| GND | GND |
| 3V3 | 3V3（目标板也可自供电，共地） |

若板子有 BOOT0/BOOT1 跳线，正常 Flash 启动时都置 0。J-Link 用户在工程选项里把探针改为 J-Link。

### 6.2 探测芯片
工具栏 **探测**：运行 OpenOCD 读 DPIDR、DEV_ID、Flash 容量并匹配型号，结果显示在输出面板与状态栏。典型错误：

| 提示 | 含义与处理 |
| --- | --- |
| 未检测到调试探针（ST-Link/J-Link）… | 驱动未装/USB 未插好/线接错 |
| 探针无法连接目标芯片… | 目标未上电、SWD 线虚接、SWD 速率过高（工程选项降到 400~1000 kHz）或芯片处于低功耗/被读保护 |
| 无法与 Cortex-M 调试口通信… | 检查 BOOT 引脚与地线 |
| 未检测到目标 Flash… | 芯片型号不在 F103 系列或目标配置异常 |

### 6.3 Flash 模式下载
1. 工具栏切到 **Flash**；
2. 点 **下载（F8）**。

流程：检查产物新鲜度 → 过期且开启“下载前自动构建”则先构建 → 复制 ELF 到纯 ASCII 临时目录 → OpenOCD `program <elf> verify reset exit` → 必须看到 `Verified OK` 才报告成功。适合最终固件，掉电不丢、复位后自动运行。

### 6.4 SRAM 模式下载
1. 工具栏切到 **SRAM**（青色）；
2. 先 **构建**（F7）生成 `build/sram/<name>.bin`；如果忘了直接点下载，且开启了自动构建，也会自动以 SRAM 模式构建；
3. 点 **下载（F8）**。

下载前软件做容量与布局检查（不通过时不触碰探针）：

| 错误码 | 含义 |
| --- | --- |
| `E_IMAGE_OUT_OF_RANGE` | 映像不在 RAM 地址范围（例如误把 Flash 布局的产物当 SRAM 下载）或初始 SP/Reset 向量非法 |
| `E_SRAM_OVERFLOW` | 映像大小或 `.bss/heap/stack` 超出 20 KiB SRAM，提示“需要 N 字节，可用 M 字节” |

通过的映像写入 `0x20000000` 并回读校验。默认引导方式为 **调试器引导**：软件把 `SCB->VTOR` 指到 RAM、设置 MSP 与 PC（Reset_Handler 带 Thumb 位）后 `resume`，程序立即从 RAM 运行，**不写 Flash**。

另一种引导方式 **BOOT 引脚引导**（工程选项 → SRAM 引导方式）：写完后执行 `reset run`，需自行把 BOOT0=1、BOOT1=1 后复位；STM32F103 上 BOOT0=1/BOOT1=1 时从内置 SRAM 启动。

> SRAM 模式特点：下载快、不消耗 Flash 擦写寿命；断电丢失。部分调试器/目标组合下引导方式可能需要切换，见 `docs/decisions.md` D-04。

### 6.5 下载日志
“下载日志”页显示 OpenOCD 原始输出（含会话脚本路径、识别信息、校验结果），错误时输出面板顶部给出中文原因与建议，并可“停止下载”（超时/取消返回 `E_TIMEOUT` / `E_CANCELLED`）。

## 7. 常见问题（FAQ）

**Q：构建报 `cannot find -lgcc` / 找不到 `crti.o`？**
A：多为工具链路径错误或 gcc 与库不配套。在欢迎页/状态栏确认 gcc 版本正常；本软件已内置中文路径规避方案，一般并非路径问题。

**Q：提示 `E_BUILD_STALE`？**
A：工程选项关闭了“下载前自动构建”，而源码/选项已改动。先构建，或重新打开自动构建。

**Q：SRAM 下载成功但程序没反应？**
A：先确认用的是 SRAM 模式构建（`build/sram/`）、映像 < 20 KiB；调试器引导受调试器复位策略影响时，改用 BOOT 引脚模式（BOOT0=1、BOOT1=1）或改用 Flash 模式。

**Q：下载报 `E_VERIFY_MISMATCH`？**
A：回读校验不一致，通常是 Flash 写保护/读保护（RDP）、供电不稳或芯片型号不匹配。可先用“探测”核对芯片，再检查供电与选项字节（读保护需用 ST-Link Utility/STM32CubeProgrammer 解除）。

**Q：工程能放中文目录吗？**
A：可以。工程目录和安装目录含中文都已处理。

**Q：支持哪些芯片？**
A：STM32F103 低容量（C4/C6/R4/R6/T4/T6）、中容量（C8/CB/R8/RB/V8/VB/T8/TB）、大容量（RC/RD/RE/VC/VD/VE/ZC/ZD/ZE）。C8 与 CB 共用模板，新建 CB 工程时默认内存布局即为 Flash 128K（`.mkproj` 的 `memory.flash.size = 131072`，Flash 链接脚本 `LENGTH = 128K`）；也可在“工程选项 → 内存布局”里改成需要的起始地址与大小。

**Q：把程序放到 Flash 偏移地址（如 Bootloader 之后 `0x08004000`）需要做什么？**
A：在“工程选项 → 内存布局”把 IROM 起始地址改为 `0x08004000`、大小按剩余空间填写（如 `32` KB），保存后重新构建即可让向量表与代码链接到该地址。由于中断向量表不再位于 `0x08000000`，需在 `SystemInit()` 或 `main()` 开头设置 `SCB->VTOR = 0x08004000UL;`，否则中断可能无法响应；界面与构建输出会给出相应警告提示。

**Q：改了 IRAM 后 SRAM 模式也变化吗？**
A：不会。自定义内存布局只用于 Flash 模式的实际运行布局；SRAM 模式下程序仍按芯片默认 RAM 布局链接与下载（20K 的 C8/CB），以保证下载器引导逻辑可用。
