# 内存布局（IROM / IRAM）

MiniKeil-F103 支持在 **工程选项 → 内存布局（IROM / IRAM，Flash 模式）** 中指定代码区（Flash / IROM）与变量区（RAM / IRAM）的起始地址和大小（兼容 Keil Target 的 `IROM1` / `IRAM1` 概念）。保存工程时会把布局写入 Flash 链接脚本的 `MEMORY` 与 `_estack`，构建前校验是否落在芯片物理范围内，并在 IROM 偏移时提示重定位中断向量表。

## 规则

| 项 | 规则 |
| --- | --- |
| IROM 起始地址 | 32 位十六进制地址（如 `0x08004000`），4 字节对齐，且在芯片物理 Flash 内 |
| IROM 大小 | KB 为单位（可写 `32`、`32K`、`32KB`、`32KiB`，支持小数），正值且为 4 字节倍数，`起始 + 大小` 不越过芯片 Flash 顶端 |
| IRAM 起始地址 | 32 位十六进制地址（如 `0x20000000`），4 字节对齐，且在芯片物理 RAM 内 |
| IRAM 大小 | KB 为单位，正值且为 4 字节倍数，`起始 + 大小` 不越过芯片 RAM 顶端 |
| 芯片物理范围 | STM32F103C8：Flash `0x08000000`–`0x0800ffff`（64 KiB）、RAM `0x20000000`–`0x20004fff`（20 KiB）；CB：Flash 128 KiB；其余型号见设备库 `flashKb` / `ramKb` |
| 生效范围 | **Flash 模式**。SRAM 模式固定使用芯片默认 RAM 布局，链接脚本 `*_SRAM.ld` 不会被改写 |

## 界面操作

1. 打开工程，点工具栏 **⚙ 工程选项**（或菜单 **工程 → 工程选项…**）；
2. “内存布局”区块显示芯片物理范围，并回填当前 Flash 链接脚本中的布局（旧工程没有 `memory` 字段或手改过 `.ld` 时同样按 `.ld` 显示）；
3. 修改 IROM / IRAM 的起始地址与大小：
   - 非法输入会立即在下方红字列出原因（未对齐、超出物理范围、非正数等），此时点“保存”会被拦截、对话框不关闭；
   - IROM 起始地址不是芯片 Flash 基址时显示黄色警告，提示设置 `SCB->VTOR = <origin>`；若 IROM 起始地址未按 0x200 对齐，还会额外提示 Cortex-M3 向量表对齐要求；
   - 点 **恢复芯片默认** 可一键填回芯片默认值（Flash 基址 + 满容量、RAM 基址 + 满容量），再点“保存”生效；
4. 点 **保存**：`.mkproj` 写入 `memory` 字段（起始地址与大小均为字节数），`configHash` 随之变化（旧产物自动判定为过期）；同时改写 Flash 链接脚本：
   - `FLASH (rx) : ORIGIN = <IROM 起始>, LENGTH = <IROM 大小>`；
   - `RAM (xrw)  : ORIGIN = <IRAM 起始>, LENGTH = <IRAM 大小>`；
   - `_estack = <IRAM 起始 + IRAM 大小>`，行尾注释更新为 `end of RAM (N KiB)`；
   - 其余注释、段定义原样保留；
5. 新建工程时 `.mkproj` 会自动写入芯片默认 `memory` 并应用到 Flash 链接脚本（C8：64K，CB：128K，RAM 20K）。

## 构建与校验

- **构建前**：`buildAll` 先校验 `project.memory`；非法布局直接返回 `E_BUILD_FAILED`（诊断含“内存布局无效 …”），不会启动 GCC；
- **构建输出**：开头打印 `内存布局：IROM 0x08004000 / 32 KiB，IRAM 0x20000000 / 20 KiB（Flash 模式）`，偏移时追加 `提示：<VTOR 警告>`；随后为 GCC 的 `--print-memory-usage` 汇总（`FLASH: … B 32 KB`、`RAM: … B 20 KB`）；
- **产物范围**：Flash 模式 `checkFlashImage` 按配置的 IROM 区域（起始 + 大小）检查镜像，越界返回 `E_FLASH_RANGE`，报错含“配置的 IROM 区域”与芯片物理 Flash；
- **ELF 结果**：中断向量表与 `.text` 起始位于配置的 IROM 起点（如 `0x08004000`），`.data` 位于 IRAM 起点；镜像起始字为初始栈顶（`IRAM 起始 + IRAM 大小`，如 `0x20004000`）。

## 向量表重定位（IROM 偏移）

当 IROM 起始地址不是芯片 Flash 基址（`0x08000000`）时，程序需要把中断向量表重定位到新的起始地址，否则中断/异常入口仍按 `0x08000000` 查找。可按芯片配置在启动阶段加一行，例如：

```c
/* main() 开头或 SystemInit() 开头 */
SCB->VTOR = 0x08004000UL;   /* 与实际 IROM 起始地址一致 */
```

软件只在选项界面与构建输出中**提示**，不会自动修改工程源码；Bootloader 跳转场景同理（由 Bootloader 或应用自行设置 `VTOR`）。若起始地址不是 0x200 的倍数，Cortex-M3 向量表对齐要求不满足，界面同样会警告。

## Keil 工程导入

打开 `.uvprojx` / `.uvproj` 时会读取 `Target/OnChipMemories` 下的 `IROM` 与 `IRAM`（`StartAddress`、`Size` 及 `Default` 标记）：

- 若 IROM/IRAM 数值有效（合法地址、大小在芯片物理范围内且 4 字节对齐），则作为 `memory` 写入生成的 `.mkproj` 并应用到生成的 Flash 链接脚本（`_estack`、`end of RAM (N KiB)` 一并更新）；偏移时在导入备注中给出 `SCB->VTOR` 提示；
- 若不可用（越界、未对齐、缺失等），回退为器件默认容量并在导入备注中说明“Keil Target 的 IROM/IRAM 布局不可用（…），已按器件 … 的默认容量生成链接脚本”；
- SRAM 链接脚本仍按器件默认 RAM 生成，不受 Keil IRAM 影响。

## 数据结构与源码位置

- `src/shared/memoryLayout.ts`（渲染层与主进程共用，纯函数）：`defaultMemoryLayout`、`effectiveMemoryLayout`、`isDefaultMemoryLayout`、`validateMemoryLayout`、`vtorWarning`、`parseHexAddress`、`parseKbSize`、`layoutToInputs`、`inputsToLayout`、`parseMemoryLayoutFromLd`、`memoryLayoutFromLd`、`formatHex32`、`formatKb`；
- `src/main/core/memoryLayout.ts`：`patchLinkerScriptText`（只改 `FLASH`/`RAM` 区域与 `_estack`，缺 `_estack` 时给警告）、`applyMemoryLayoutToLinkerScript`（按需读写 Flash `.ld`，无变化不写盘）；
- `src/main/core/projectStore.ts`：`.mkproj` 的 zod 校验增加可选 `memory`；
- `src/main/core/uvprojxImport.ts`：继承 Keil `OnChipMemories/IROM`、`IRAM`；
- `src/main/controller.ts`：新建/保存时应用布局，构建前校验并输出布局与提示；
- `src/main/build/buildAll.ts`、`src/main/download/imageCheck.ts`、`src/main/build/manifest.ts`：布局校验、范围检查、配置指纹；
- `src/renderer/src/components/Dialogs.tsx`（`OptionsDialog`）与 `src/renderer/src/styles.css`：内存布局表单、即时校验、VTOR 警告、恢复默认。

`.mkproj` 示例：

```json
"memory": {
  "flash": { "origin": 134234112, "size": 32768 },
  "ram":   { "origin": 536870912, "size": 20480 }
}
```

（`134234112 = 0x08004000`，`536870912 = 0x20000000`；单位均为字节。字段可省略，旧工程照常加载并沿用 `.ld` 中的既有布局。）

## 测试覆盖

- `tests/unit/memoryLayout.test.ts`：默认值/输入解析与格式化、越界/未对齐/非正数/非 4 字节倍数校验、CB 128K 容量、VTOR 警告（默认无警告、偏移含 `SCB->VTOR = 0x08004000`、非 0x200 对齐提示）、`.ld` 解析与 patch（偏移布局、重复应用幂等、恢复默认还原模板、缺区域报错、缺 `_estack` 警告）、磁盘改写、`.mkproj` 的 `memory` 校验；
- `tests/unit/imageCheck.test.ts`：按配置 IROM 布局校验镜像；
- `tests/unit/projectStore.test.ts`：可选 `memory` 接受与非法拒绝；
- `tests/unit/uvprojxImport.test.ts`：Keil IROM/IRAM 继承、链接脚本与 `_estack`、VTOR 备注、SRAM ld 保持默认、越界回退默认；
- `tests/integration/memoryLayout.test.ts`：最小模板默认布局基线；`IROM 0x08004000/32K + IRAM 0x20001000/12K` 应用后 `configHash` 过期、真实 GCC Flash 构建成功（`flashTotal 32768` / `ramTotal 12288` / 初始 SP `0x20004000`、向量表与入口位于 IROM、RAM 段在 `[0x20001000, 0x20004000]`）、SRAM 模式保持 20K 与 `0x20005000`；无效布局（Flash 128K 超 C8）构建前被拒（`E_BUILD_FAILED`、诊断含“内存布局无效”与“超出芯片物理空间”）。
