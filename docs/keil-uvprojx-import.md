# 打开 Keil MDK 工程（.uvprojx / .uvproj）

MiniKeil-F103 可以直接打开 Keil uVision 生成的工程文件，无需先在 Keil 里导出。

## 使用方法

1. 点欢迎页或工具栏的 **打开工程**，文件类型选择 `MiniKeil / Keil 工程 (*.mkproj, *.uvprojx, *.uvproj)`；
2. 选择如 `PasswordBox\MDK-ARM\PasswordBox.uvprojx`；
3. 软件自动在工程根目录（`PasswordBox\`）生成：
   - `PasswordBox.mkproj` —— MiniKeil 工程文件，之后可像普通 `.mkproj` 一样打开、编辑、构建、下载；
   - `.minikeil\startup_stm32f10x_md.s`（GCC 启动文件）、`.minikeil\core_cm3.c`（GCC 15 兼容副本）、`.minikeil\STM32F103C8_FLASH.ld` / `_SRAM.ld`、`.minikeil\import-notes.txt`（导入说明）；
4. 左侧工程树上方会出现蓝色“Keil 导入提示”，鼠标悬停可看全部提示；
5. 点 **构建** 即可。示例 PasswordBox 工程：Flash 10664 B / RAM 2704 B，0 错误（`oledfont.h` 1 条 `-Wmissing-braces` 警告来自原字库数组写法）。

**原 Keil 工程不被修改**：`.uvprojx`、`startup\arm\startup_stm32f10x_md.s`、`core_cm3.c` 及所有源码保持原样，可以在 Keil 中继续使用。MiniKeil 只新增 `*.mkproj`、`.minikeil\`、`build\`。

## 自动完成的兼容转换

| Keil 工程里的内容 | MiniKeil 的处理 |
| --- | --- |
| `<Device>`（如 STM32F103C8 / STM32F103C8T6） | 映射到器件库型号；目前支持中容量：C8、CB、R8、RB、V8、VB、T8、TB |
| `<Define>` | 原样作为预定义宏（如 `USE_STDPERIPH_DRIVER`、`STM32F10X_MD`） |
| `<IncludePath>`（`..\` 分号分隔） | 相对 `.uvprojx` 解析，改为相对工程根目录的 `/` 路径 |
| `<Groups>/<File>` | 保留分组；只收录可编译的 `.c/.cpp/.s`，自动跳过 `.h` |
| Keil ARM 汇编启动文件 `startup_*.s` | 替换为内置 GCC 启动文件 `.minikeil/startup_stm32f10x_md.s` |
| `core_cm3.c` | 替换为内置 GCC 15 兼容副本（修正 `strex` 内联汇编） |
| `<OnChipMemories>` 的 `IROM` / `IRAM`（`StartAddress` / `Size`） | 读取第一个 `IROM` 与 `IRAM` 作为 SROM/IRAM 内存布局（D-19）：数值有效（在芯片物理范围内且 4 字节对齐）时写入 `.mkproj` 的 `memory`，Flash 链接脚本据此设置 `FLASH`/`RAM` 的 `ORIGIN`/`LENGTH` 与 `_estack`（并备注“已继承 Keil 内存布局…”；IROM 偏移时附 `SCB->VTOR` 提示）；无效时回退器件默认容量并备注；`_SRAM.ld` 始终按器件默认 RAM 生成 |
| `.sct` 分散加载文件 | 忽略，按内存布局（继承自 `IROM`/`IRAM` 或器件默认 Flash/RAM）生成 `_FLASH.ld` 与 `_SRAM.ld` |
| `.lib` / `.a` 静态库、`.o` | 跳过并提示（ARM 格式 GCC 无法链接） |
| MicroLIB、ARMCC `MiscControls` | 忽略并提示；MiniKeil 使用 newlib-nano，`printf` 需自行实现 `_write` |

## 重新导入

若工程根目录已存在同名 `.mkproj`，再次打开 `.uvprojx` 时会直接打开已有 `.mkproj`（不会覆盖你在 MiniKeil 里改过的设置）。要按 Keil 工程重新生成，删除该 `.mkproj` 后再打开 `.uvprojx`。

## 已知限制

- 仅支持中容量 STM32F103；高/低容量型号的 GCC 启动文件未内置。
- Keil RTE 组件、Pack 内的 `RTE_Components.h`、C++ 标准库不自动处理。
- ARMCC 私有语法（`__asm void` 块、`__irq`、`__at`、`__packed`、`__use_no_semihosting` 等）不会自动翻译，GCC 会报错，需手动改写源码。
- Keil 的优化等级、警告级别等编译选项不迁移，统一使用 GCC 默认参数（`-std=gnu11 -O2 -g3 -Wall`）。
- 内存布局只继承单个 `IROM` 与单个 `IRAM`（不处理 Keil 的多块分散内存/外部 RAM 区域）；IROM 被搬到非 `0x08000000` 地址时需要在启动代码里自行设置 `SCB->VTOR`（导入提示与工程选项/构建输出都会给出警告）；SRAM 下载模式固定使用芯片默认 RAM，不受 Keil `IRAM` 中缩容或偏移的影响。
