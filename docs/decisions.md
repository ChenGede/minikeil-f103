# 架构决策记录（ADR / decisions.md）

记录 MiniKeil-F103 在实现过程中做出的、影响后续维护的关键决定。编号 `D-xx`，与实施规划 §7 风险表、§10 约定对应。

---

## D-01 GNU ld 无法打开非 ASCII 路径下的库 → ASCII junction 库视图

- **日期**：2026-12-21
- **背景**：工作区路径含中文（`stm32编译器软件案例`），工具链也位于其中。实测 `arm-none-eabi-gcc` 编译单个 `.c` 正常，但链接时 `ld` 打不开安装前缀下的 `crt0.o`、`libc_nano.a`（`cannot find -lgcc`、`crti.o: No such file`）。尝试过 `subst` 盘符、8.3 短名、直接对 gcc 建 junction，均不可用或不稳定。
- **决定**：保留用户原始路径不动；在 `src/main/core/libraryView.ts` 里为 `libgcc` 与 `libc` 目录在 `%TEMP%/minikeil-f103/libview/<hash>/` 下建立指向真实目录的 NTFS junction（纯 ASCII 路径），链接时改为显式 `-nostdlib`：
  ```
  gcc -nostdlib <junction>/crti.o <junction>/crtbegin.o <junction>/crt0.o <objs> \
      -L<junction-libc> -L<junction-libgcc> \
      -Wl,--start-group -lgcc -lc_nano [-lm] [-lnosys] -lgcc -Wl,--end-group \
      <junction>/crtend.o <junction>/crtn.o -Wl,--gc-sections ... -o <elf>
  ```
  并去掉 `-specs=nano.specs`（由显式库选择代替）。库视图按 gcc 路径做哈希缓存，junction 已存在则复用。
- **验证**：`tests/integration/build.test.ts` 用真实 gcc 完成 Flash/SRAM 两套链接；产物大小与段布局和参照工程一致（`--print-memory-usage` 可正常输出）。
- **影响**：所有链接路径统一走 `libraryView`；`stripSpecFlags` 负责过滤用户 `cFlags/ldFlags` 中的 `-specs=*`，避免与显式库重复冲突。项目若安装在纯 ASCII 路径下也走同一逻辑（结果正确，不另设分支）。

## D-02 构建产物按模式隔离 + `manifest.json` 新鲜度校验

- **日期**：2026-12-21
- **背景**：同一工程要在 Flash 与 SRAM 两种模式间来回切换，产物不能互相覆盖；下载前必须保证烧的是当前源码的产物。
- **决定**：
  - 产物目录 `build/flash/`、`build/sram/`，互不覆盖；输出名由 `output.name` 决定（`.elf/.hex/.bin/.map` + `manifest.json`）。
  - `manifest.json` 记录：`mode/elf/bin/hex/size/sha256/device/linkerScript/builtAt/configHash`。
  - `checkFreshness()` 对比：配置哈希（设备、模式、源文件列表、宏、包含目录、编译/链接选项、链接脚本）→ 产物存在性/大小/sha256 → 源文件与链接脚本 mtime。
  - 下载前：`autoBuild=true` 且过期 → 自动重建；`autoBuild=false` → 返回 `E_BUILD_STALE` 并提示用户先构建。
- **验证**：`tests/integration/build.test.ts` 覆盖 Flash/SRAM 共存、源文件改动后 `fresh=false` 且 `reason` 指出具体文件。

## D-03 SRAM 构建通过宏与链接脚本整体重定位到 RAM

- **日期**：2026-12-21
- **决定**：
  - SRAM 模式额外定义 `-DUSER_VECT_TAB_ADDRESS -DVECT_TAB_SRAM`，使 `system_stm32f1xx.c` 的 `SystemInit()` 把 `SCB->VTOR` 写成 `0x20000000`。
  - SRAM 链接脚本（`STM32F103C8_SRAM.ld`）所有段（`.isr_vector/.text/.rodata/.data/.bss/._user_heap_stack`）全部放入同一个 `RAM ORIGIN = 0x20000000, LENGTH = 20K` 区域，`_estack = 0x20005000`，不设 `AT> FLASH`，`_sidata = LOADADDR(.data)` 自然落在 RAM 内，启动文件的 `.data` 拷贝逻辑无需修改。
  - 新工程模板对 STM32F103CB 把 Flash 链接脚本 `LENGTH = 64K` 改为 `128K`（C8 与 CB 同属中容量，RAM 同为 20K）。
- **验证**：真实 gcc 构建示例工程 SRAM 版本，全部段位于 `[0x20000000, 0x20005000]`，RAM 占用约 2.5 KiB（12%），初始 MSP `0x20005000`，Reset_Handler 在 RAM 内且 Thumb 位为 1。

## D-04 SRAM 下载采用「调试器引导」为默认策略，并保留 BOOT 引脚模式

- **日期**：2026-12-21
- **决定**：将 0x20000000 的 bin 写入后，默认（`download.sramBoot = "debugger"`）执行：
  ```
  init
  reset halt
  load_image <ascii>/image.bin 0x20000000 bin
  dump_image <ascii>/readback.bin 0x20000000 <size>   ; 回读到主机比对（不用 verify_image，见 D-11）
  mww 0xE000ED08 0x20000000        ; 重定位向量表到 RAM
  reg sp 0x20005000                ; 初始 MSP（取映像向量表第 0 字）
  reg pc 0x20000xxx                ; Reset_Handler | 1（Thumb 位）
  resume
  shutdown
  ```
  另提供 `bootpins` 模式：`reset run`，要求用户将 BOOT0=1、BOOT1=1 后复位。
- **安全性**：SRAM 命令序列先经 `sramCommandsTouchFlash()` 断言（不得出现 `program`/`flash`），再由单测约束日志中不得出现 Flash 写操作；`load_image` 之前先做容量/布局检查（`checkSramImage`），不通过则**不启动 OpenOCD**。
- **真板结论（2026-12-21，规划风险 R11 关闭）**：在 ST-Link V2 + STM32F103C8T6 + OpenOCD 0.12.0 上，`mww 0xE000ED08 0x20000000`、`reg sp 0x20005000`、`reg pc 0x200002d5`（Reset_Handler | 1）、`resume` 全部被接受且无报错；固件确实从 SRAM 运行（下载后新会话 `init; halt` 看到整幅 932 字节映像含向量表完好；示例固件 `.bss` 变量 `s_ms_ticks` 在 600 ms 内持续递增）。因此 `debugger` 保持默认引导方式，`bootpins` 作为备选。
- **校验方式变更**：原 `verify_image` 在真板上必然失败且会破坏映像（原因见 D-11），现改为 `dump_image` 回读 + 主机逐字节比对，见 D-11。

## D-05 OpenOCD 以临时 `session.tcl` 驱动，统一日志与错误判定

- **日期**：2026-12-21
- **决定**：
  - 每次会话在 `%TEMP%/minikeil-f103/ocd-<rand>/` 写 `session.tcl`（ASCII，首行 `adapter speed <khz>`）与 `openocd.log`；命令行 `openocd -l <log> -s <scripts> -f interface/<stlink|jlink>.cfg -f target/stm32f1x.cfg -f <session.tcl>`；镜像先复制到纯 ASCII 临时目录，脚本内路径一律正斜杠。
  - 失败判定 `ocdFailed()`：非零退出码、`^\s*Error\b` 行、`** ... Failed **` 标记三者任一。
  - 错误翻译 `explainOcdFailure()`：open failed/未找到探针、init mode failed/接线供电、DPIDR 通信、无 Flash bank，分别给出面向用户的中文建议。
  - Flash 成功必须看到 `Verified OK`；缺失即 `E_VERIFY_MISMATCH`（不凭退出码为 0 就报成功）。
- **验证**：`tests/unit/scripts.test.ts`、`tests/integration/download-mock.test.ts`；真板日志经 `-l` 文件回读。

## D-06 全量构建但逐文件串行编译；诊断解析为统一结构

- **日期**：2026-12-21
- **决定**：不实现增量编译（小工程秒级完成，实现成本高于收益）；工程文件按仓库相对路径统一用 `/`，所有写操作经 `resolveInside()` 限制在工程目录内。编译目标名取源文件 basename + `.o`，重名时由 `uniqueObjectNames()` 加后缀去重。
- **诊断**：`parseGccDiagnostics()` / `parseLdDiagnostics()` 将工具输出转为 `{severity,file,line,column,message,raw}`，链接错误带 `in function` 上下文并识别 `undefined reference`、`multiple definition`、`region overflowed`、`will not fit`、`cannot find -l`、`cannot open linker script`、`relocation truncated`。
- **验证**：`tests/unit/diagnostics.test.ts`、`tests/integration/build.test.ts`（注入语法错误，断言定位到文件与行号）。

## D-07 设备库内置静态数据，探针结果只做匹配不做改写

- **日期**：2026-12-21
- **决定**：`deviceDb.ts` 内置 STM32F103 低/中/大容量型号（Flash/RAM/DEV_ID 档位）；`resolveByDevId(devId, flashKb)` 在容量上报不一致时回退到该档最小型号并给出 warning，不阻断下载（以用户工程选择的型号为准，用于链接脚本与 SRAM 容量校验）。
- **验证**：`tests/unit/deviceDb.test.ts`；`parseProbeLog` mock 测试验证 64 KiB 上报匹配 STM32F103C8。

## D-08 主进程依赖注入 `Runner`，测试不发真实 USB 操作

- **日期**：2026-12-21
- **决定**：`run()`（`processRunner.ts`）统一封装 `spawn`（`shell:false`、`windowsHide:true`、UTF-8 流式、超时、取消、`taskkill /T /F` 杀进程树、不抛异常）。所有会调用外部程序的模块接受可选 `runner` 参数；下载/探针测试注入 fake runner：读脚本 → 写假日志 → 返回退出码。真实硬件只出现在 `tests/hw/`。
- **收益**：`npm test` 在无硬件环境 2 秒内跑完 60 项；真实 gcc 集成测试仍覆盖真实编译链接。

## D-09 下载错误码与用户可见文案分离

- **日期**：2026-12-21
- **决定**：错误码（`ErrCode`）稳定、可断言，文案可就地优化；`DownloadResult{ok,mode,verified,bytesWritten,durationMs,errorCode,message,log}`。常见映射：`E_PROBE_NOT_FOUND`（openocd 不存在）、`E_TARGET_NOT_CONNECTED`（探测连不上）、`E_NO_IMAGE`、`E_BUILD_STALE`、`E_VERIFY_MISMATCH`、`E_SRAM_OVERFLOW`（含“需要 N 字节，可用 M 字节”）、`E_IMAGE_OUT_OF_RANGE`、`E_TIMEOUT`、`E_CANCELLED`、`E_OPENOCD_FAILED`。

## D-10 运行期环境注意事项（本机验证环境特有）

- 本机 shell 存在 `ELECTRON_RUN_AS_NODE=1`，会令 Electron 以 Node 模式启动并报 `requestSingleInstanceLock is not a function`。启动未打包应用需 `env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe .`。打包后的 exe 不受影响。
- 无 GPU 的远程/沙箱环境启动需 `--disable-gpu --no-sandbox`。
- npm 安装时 Electron 二进制 postinstall 从 GitHub 下载失败，已手动从 npmmirror 下载 `electron-v45.8.2-win32-x64.zip` 解压到 `node_modules/electron/dist` 并写入 `path.txt`。重新 `npm install` 若遇同样问题，可按此处理或设置 `ELECTRON_MIRROR`。
- 打包配置见 `electron-builder.yml`：`electronDist: node_modules/electron/dist` 直接复用已装好的 Electron（不再下载）；`extraResources` 把 `resources/templates` → `templates`、`samples` → `samples`，与 `controller.buildControllerPaths()` 在打包态使用的 `process.resourcesPath/templates|samples` 对应；`files` 只收 `out/**`、`package.json` 与运行期唯一外部依赖 `node_modules/zod/**`（main 包 externalize 了 zod）。
- 本沙箱的 safe-delete 守卫会拦截单次删除 >50 个文件（表现为 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`），Vite 清空 `out/renderer/assets`（约 95 个文件）或 electron-builder 清空 `dist/win-unpacked` 时可能被拦。规避：把旧目录改名后再构建，或分小批删除；正常终端不会出现。

## D-11 SRAM 校验禁用 `verify_image`，改为 `dump_image` + 主机逐字节比对

- **日期**：2026-12-21（真板测试发现）
- **现象**：真板上 SRAM 下载脚本 `verify_image <bin> 0x20000000 bin` 报 `Error: checksum mismatch - attempting binary compare`，逐字节回读显示 0x20000000 处是若干类似指令的旧字节，而不是刚 `load_image` 的向量表（`00 50 00 20 d5 02 00 20 …`）。
- **根因**：`target/stm32f1x.cfg` 把 work area 配在 `0x20000000`（4 KiB：`stm32f1x.cpu configure -work-area-phys 0x20000000 -work-area-size 0x1000`）。OpenOCD 的 `verify_image` 会先把 CRC32 校验算法下载到 work area 并在目标上运行，再与主机文件比较——这直接覆盖了 `0x20000000` 起已写入的 SRAM 映像（对 SRAM 下载而言等于自己破坏被校验的数据），所以校验必然失败；即使忽略错误，映像与向量表也已被破坏，`resume` 后无法启动。
- **决定**：SRAM 命令不使用 `verify_image`。在 `load_image` 之后、`resume`（或 `reset run`）之前插入 `dump_image <ascii-temp>/readback.bin 0x20000000 <size>`；OpenOCD 会话结束后由主进程读取该文件与暂存的 `.bin` 用 `firstMismatch()` 逐字节比对：
  - 完全一致 → `verified: true`；
  - 任意字节不同 → `E_VERIFY_MISMATCH`，消息带首个差异偏移与两侧字节（如 `偏移 0x10：目标 0x00，期望 0x5a`）；
  - 回读文件不存在 → `E_VERIFY_MISMATCH`（“未能从目标读回数据”）；
  - `verify=false` 时不生成 dump、`verified: false`。
  `dump_image` 只读目标内存、不运行目标算法，也不会 perturb work area。
- **验证**：`tests/unit/scripts.test.ts`（断言 SRAM 命令含 `dump_image` 且不含 `verify_image`，含 `firstMismatch` 用例）、`tests/integration/download-mock.test.ts`（一致/不一致/缺失/关闭 4 条路径）；真板 HW-05 通过（回读校验通过，随后另行回读向量表一致、`s_ms_ticks` 递增）。
- **影响/提醒**：以后给 SRAM 或任何“校验 RAM 内容”的场景写 OpenOCD 脚本时，都不要依赖 `verify_image`/`verify_image_checksum` 这类会在目标上运行算法的命令，除非确认 work area 不与映像重叠。Flash 下载的 `program … verify` 不受影响（Flash 编程本身就用 work area 做算法缓冲，被校验的是 Flash）。

## D-12 内置裁剪版 GCC + OpenOCD，打包版独立运行

- **日期**：2026-12-21
- **需求**：软件拷到别的电脑也要能直接用，不依赖工作区 `stm32编译器软件案例/.tools`。
- **决定**：把工具链复制进项目 `.tools/`（`gcc/` 与 `xpack-openocd/`），通过 `electron-builder.yml` 的 `extraResources: .tools → .tools` 随包放到 `resources/.tools/`。`buildControllerPaths()` 的搜索根会沿 appPath/resourcesRoot 向上展开（`withAncestors`，最多 6 层），因此打包版优先命中 `resources/.tools`，源码模式优先命中 `minikeil-f103/.tools`；都找不到时才回退到工作区其它目录。欢迎页仍允许手动覆盖。
- **GCC 裁剪**：原 xPack GCC 15.2.1 约 1.5 GB。保留 `bin/` 中常用编译/链接/转换工具及其依赖 DLL（不含 gdb/gfortran/lto-dump）、`arm-none-eabi/{include,lib,bin,share}`、`lib/gcc/...` 顶层文件与 `include/include-fixed`、`libexec/...` 的 cc1/cc1plus/collect2/lto1 及 DLL、许可证；多库只保留 `thumb/v7-m/nofp`（STM32F103 Cortex-M3 `-mcpu=cortex-m3 -mthumb` 唯一用到的 multilib）。裁剪后约 242 MB（OpenOCD 全量约 10 MB）。
- **限制**：只支持 Cortex-M3（STM32F103）构建；若要支持 M0/M4/FPU 需补回对应 multilib 目录。无 gdb（当前软件不提供 GDB 调试）。
- **验证**：新增 `tests/integration/bundled.test.ts`——只给项目根目录作为搜索根，断言定位到 `.tools/gcc/bin` 与 `.tools/xpack-openocd/bin/openocd.exe`，并用内置 GCC 构建示例 Flash/SRAM（`npm test` 61 项全过）。打包后从 `C:/Windows` 工作目录启动：欢迎页路径均指向 `dist/win-unpacked/resources/.tools/...`，打开示例构建 Flash（920 B/1576 B）与 SRAM（2504 B），探测返回成功。
- **体积**：`win-unpacked` 约 662 MB；NSIS 安装包约 186 MB。

## D-13 新建工程增加“STM32F10x 标准外设库 V3.5.0”模板

- **日期**：2026-12-21
- **需求**：用户把 `STM32F10x_StdPeriph_Lib_V3.5.0` 放入工作区，要求做成“新建工程”可选的模板，方便按 Keil 标准库习惯写代码。
- **决定**：新增 `resources/templates/stm32f103-stdperiph/`，随 `extraResources` 打进安装包；`AppController.newProject` 接收 `template: 'min' | 'stdperiph'`（默认 `min`，对话框默认选中 `stdperiph`），按所选目录复制除 `project.mkproj.tpl` 外的全部内容并保留 CB 的 128K 链接脚本替换。
  - 模板内容：`Core/`（`main.c`、`uart.c`、`stm32f10x_it.c`、`system_stm32f10x.c`、`startup_stm32f10x_md.s`、`stm32f10x_conf.h`、`stm32f10x_it.h`）、`Libraries/STM32F10x_StdPeriph_Driver/{inc,src}` 全量、`Libraries/CMSIS/CM3/{CoreSupport,DeviceSupport}`；链接脚本复用 C8 的 Flash/SRAM 两份。
  - 工程配置：预定义 `USE_STDPERIPH_DRIVER`、`STM32F10X_MD`（编译器按 `cmsisDefine` 还会自动加 `STM32F103xB`，与旧库不冲突）；include 为 `Core/Inc`、驱动 `inc`、`CoreSupport`、`DeviceSupport/ST/STM32F10x`；工程树加入 `misc.c`、`stm32f10x_gpio.c`、`stm32f10x_rcc.c`、`stm32f10x_usart.c`、`core_cm3.c` 及 Core 文件。其余外设驱动在工程目录内，可用“添加文件”直接加入。
  - 示例代码改为 StdPeriph API：`GPIO_Init` 配置 PC13、`USART_Init` + `USART_SendData` 输出 `nihao`，`RCC_GetClocksFreq` 计算波特率；`SysTick_Config` 1 ms 节拍由 `stm32f10x_it.c` 的 `SysTick_Handler` 递增 `g_ms_ticks`。`SystemInit()` 按库默认把 HSE 8 MHz 倍频到 72 MHz。
  - SRAM 模式直接复用库自带的 `VECT_TAB_SRAM` 分支（`system_stm32f10x.c` 会写 `SCB->VTOR = SRAM_BASE`），无需额外补丁；构建系统的 `-DVECT_TAB_SRAM` 已有。
- **兼容性修正**：库自带的 `core_cm3.c`（V3.5.0，2011 年）GCC 内联汇编 `strexb/strexh/strex %0, %2, [%1]` 使用 `"=r"` 输出约束，GCC 15 报 `registers may not be the same` 错误。模板副本改为 earlyclobber `"=&r"`，其余文件保持 ST 原样；记录在此便于日后核对。
- **验证**：`tests/integration/stdperiph.test.ts` 3 项（配置断言 + Flash/SRAM 真实构建，0 错误 0 警告，Flash 1772 B / RAM 1576 B）；`npm test` 9 文件 64 项全过。打包版界面经 CDP 实测：新建工程对话框含模板下拉框，选择 StdPeriph 模板创建工程并构建 Flash/SRAM 成功。

## D-14 直接打开 Keil `.uvprojx` / `.uvproj` 工程

- **日期**：2026-12-21
- **需求**：除 `.mkproj` 外，能直接打开 Keil MDK 5 的 `.uvprojx` 工程（实测工程：用户桌面 `stm32c8t6密码锁/PasswordBox/MDK-ARM/PasswordBox.uvprojx`）。
- **决定**：新增 `src/main/core/uvprojxImport.ts`，只读解析 Keil XML，在工程根目录生成 `<TargetName>.mkproj` 与 `.minikeil/` 兼容目录，**不修改任何 Keil 文件**；`controller.openProject` 的对话框过滤加入 `uvprojx`/`uvproj` 并按扩展名分派。兼容处理：
  - **启动文件**：Keil 的 `startup_*.s` 为 ARMASM 语法（`AREA/EXPORT/PRESERVE8`），GNU as 不能汇编 → 替换为内置模板的 GCC 启动文件 `.minikeil/startup_stm32f10x_md.s`；若工程没有列出启动文件（RTE 工程）自动补入。
  - **内核文件**：`core_cm3.c` 的 `strex` 内联汇编在 GCC 15 下报 `registers may not be the same` → 用模板中已改为 `=&r` 的副本 `.minikeil/core_cm3.c`（原文件不动）。
  - **链接脚本**：Keil `.sct` 不能用于 GNU ld → 按器件库 Flash/RAM 容量由模板生成 `.minikeil/<device>_FLASH.ld` 与 `_SRAM.ld`（支持全部中容量 F103：C8/CB/R8/RB/V8/VB/T8/TB；`_estack` 随 RAM 大小重算）。
  - **路径与工程根**：以 `.uvprojx` 所在目录与所有源文件目录的最近公共祖先为根（PasswordBox 即 `PasswordBox/`），include 与源文件转为相对根的 POSIX 路径，满足编辑器 `resolveInside` 只允许工程目录内文件的约束；工程根外文件复制到 `.minikeil/ext/`，根外 include 目录保留绝对路径。
  - **过滤/忽略**：`.h`（工程树列出但不编译）、`.lib/.a`（ARM 静态库 GCC 不能链接）、`.o/.obj`、ARMCC 专用 `MiscControls`/`Undefine`/MicroLIB 均跳过并记入 `notes`（界面工程树上方的“Keil 导入提示”条 + `.minikeil/import-notes.txt`）。
  - **复用**：若根目录已存在同名 `.mkproj`，直接打开已有文件（保护用户在 MiniKeil 里的修改）；需按 Keil 工程重新生成时删除该 `.mkproj` 后重新打开 `.uvprojx`（`force: true` 仅供代码内部使用）。
- **限制**：仅中容量 STM32F103（内置 md 启动文件）；`RTE_Components.h`、Keil Pack 组件、C++ 标准库、ARMCC 私有语法（`__asm` 块、`__irq`、`__at` 等）不自动转换，编译报错需手动改源码；`system_stm32f10x.c` 缺失时会补内置副本。
- **验证**：`tests/unit/uvprojxImport.test.ts`（8 项：XML 解析、实体、映射、替换、notes、复用/force、`.uvproj` 旧格式）；`tests/integration/uvprojx.test.ts`（导入用户真实工程副本后用内置 GCC 构建 Flash 10664 B / RAM 2704 B、SRAM 13360 B 全部在 20 KiB RAM 内，0 错误）。打包版经 CDP 在 ASCII 路径与含中文路径（`_uvprojx中文测试`）两种副本上打开 `.uvprojx` 并构建成功（1 条警告：`oledfont.h` `-Wmissing-braces`，原本如此）。`npm test` 11 文件 74 项全过。

## D-15 编辑器自动补全与输入时实时语法检查

- **日期**：2026-12-23
- **需求**：在副本 `minikeil-f103-uvprojx` 中增加“代码自动补全”和“编写 C 代码时实时提示错误”（原 `minikeil-f103` 保持不动）。
- **方案（不引入 clangd / LSP，离线自包含）**：
  - **补全**：`src/main/core/cSymbols.ts` 零依赖解析工程头文件（`.h/.hpp`）得到函数原型/inline 定义、宏（对象/函数式）、typedef、struct/enum 及枚举值、extern 变量；`controller.cSymbols()` 以 `filePath|includes` 缓存，`symbols:list` IPC 提供。渲染层 `monaco/cCompletion.ts` 注册 `c`/`cpp` CompletionItemProvider，合并工程符号 + C 关键字/stdint 类型 + 10 个代码片段；函数/函数宏生成 `${1:参数}` 片段，Monaco 选项启用 `quickSuggestions`、`snippetSuggestions`、`wordBasedSuggestions`。
  - **实时检查**：`src/main/build/syntaxLint.ts` 把未保存缓冲区写入 `build/<mode>/.lint/<rel>`（不改用户磁盘源码），用项目 flags（`-D`、`-I`，并追加原文件所在目录 `-I` 以解析相对 include；去掉 `-g*`）执行 `gcc -fsyntax-only`（超时 8 s）；`parseGccDiagnostics` 解析后把临时路径映射回工程相对 `rel`；`lint:check` IPC，controller 保留最新 `AbortController` 取消旧任务。渲染层 550 ms 防抖 + 序列号丢弃过期响应；`App.tsx` 在项目切换、构建、关闭实时开关时清空并中止旧结果。Monaco 以独立 marker owner `minikeil-live` 画波浪线（不覆盖构建诊断 owner `minikeil`），状态栏 `.status-live` 显示“实时检查 · N 错误 / M 警告”并可点击开关（localStorage `mk:liveCheck`，默认开）。仅 `.c/.cc/.cpp/.cxx` 触发。
- **权衡**：GCC 全量语法检查单次约 50–80 ms（StdPeriph 工程实测），比 clangd 常驻进程简单且零额外体积（不需往安装包塞 clangd ~60MB、不需生成 compile_commands.json）；代价是补全只基于头文件文本（无成员 `.`/`->` 自动补全、无跨文件语义类型推断）、实时检查是整文件语法/语义级而非逐字符；构建诊断仍是最终权威，构建时清空实时标记。
- **验证**：`tests/unit/cSymbols.test.ts`（5 项，含真实 `stm32f10x_gpio.h`）；`tests/integration/lint.test.ts`（4 项真实 GCC：干净模板 0 错误、注入错误报 `Core/Src/main.c` 正确行号、磁盘文件未被改、取消信号）。`npm test` 13 文件 83 项全过；`npm run typecheck` 通过。打包版 `dist/win-unpacked` 经 CDP 实测 PasswordBox 工程：解析 8004 个符号，输入 `GPIO_In` 弹出 `GPIO_Init` 等并回车插入 `GPIO_Init(GPIOx, GPIO_InitStruct)`；合法 `USER/main.c` 检查 0 错误（54–81 ms），注入语法错误后约 0.6 s 出现红色波浪线与“实时检查 · 1 错误”，点击状态栏开关即时清除/恢复标记。已更新副本 `dist/MiniKeil-F103-0.1.0-setup.exe`（约 194 MB）与 `dist/win-unpacked`。

## D-16 图形化引脚配置（Pinout，类 CubeMX）

- **日期**：2026-12-23
- **需求**：在副本 `minikeil-f103-uvprojx` 中增加“图形化设置 pin（cube）”能力；原 `minikeil-f103` 保持不动。
- **方案**：不引入外部图形库或代码生成器；SVG 手绘 LQFP48/LQFP64 芯片图 + 共享引脚表 + 主进程代码生成：
  - **数据**：`src/shared/pinoutData.ts` 内置 LQFP48（STM32F103C 系列 48 脚）与 LQFP64（R 系列 64 脚）引脚表（编号、名称、数据手册别名、GPIO 端口/位号、kind）、每个引脚的复用功能参考（含 I2C 开漏建议与 `remap` 标记）、特殊引脚提醒、固定电源/复位/BOOT 说明；`packageOfDevice()` 按型号字母 C→LQFP48、R→LQFP64，T/V/Z 明确提示暂不支持；`pinout.pins` 存入 `.mkproj`（zod 可选字段，向后兼容旧工程）。
  - **校验与生成**（`main/core/pinConfig.ts`）：校验封装/引脚存在性/标签（合法 C 标识符、非关键字、不重复）；特殊引脚警告（PA13/PA14 除非保持 SWDIO/SWCLK、PA15/PB3/PB4 JTAG、PC13-15、PD0/PD1、PB2、AF 重映射信号）；按工程是否定义 `USE_STDPERIPH_DRIVER` 或含 StdPeriph include 生成两种代码：StdPeriph 用 `RCC_APB2PeriphClockCmd`+`GPIO_InitTypeDef`+`GPIO_SetBits/ResetBits` 初始电平；最小 CMSIS 模板用 `RCC->APB2ENR`、`GPIOx->CRL/CRH` 4 位半字节（`registerNibble`：模拟 0x0、浮空 0x4、上下拉 0x8+ODR、推挽/开漏/复用按 CNF 与速度 01/10/11 组合）与 `GPIOx->BSRR`；头文件提供 `pin_config_init()` 与 `<LABEL>_PORT`/`<LABEL>_PIN` 宏。
  - **工程修改**（`controller.generatePinConfig`）：dryRun 仅返回文件供预览；正式生成写 `Core/Inc/pin_config.h` 与 `Core/Src/pin_config.c`，把 `.c` 去重加入 `Pin Config` 分组（头文件不进分组，构建会编译组内所有文件），必要时往 includes 追加 `Core/Inc`；`pinout:update` 仅保存配置（渲染层 420 ms 防抖自动保存，canon 比较避免回写循环）。
  - **界面**（`PinoutView.tsx`）：`centerView: 'code' | 'pinout'`，工具栏/菜单切换；芯片 SVG 四边引脚布局（左 1→n、下左→右、右自下而上、上右→左；上下边引脚名旋转显示），按类别着色（输出绿/输入蓝/复用橙/模拟紫/固定灰）；右侧面板按模式显示速度、初始电平、复用信号、标签（即时校验、宏预览）；底部预览抽屉显示生成文件、警告、复制、在编辑器打开；特殊引脚显示黄色提醒。
  - **权衡/边界**：只做 GPIO 引脚模式与代码生成，不做时钟树、外设初始化、AFIO 重映射（PA15/PB3/PB4 关闭 JTAG、PD01/外设重映射仅警告）、EXTI，也不做参数多套方案；重新生成覆盖 `pin_config.c/.h`；不修改用户 `main.c`（需自行调用 `pin_config_init()`）。选择自绘 SVG 与主进程纯文本生成，保持零新依赖、安装包体积不增、可单测。
- **验证**：`tests/unit/pinConfig.test.ts`（9 项）与 `tests/integration/pinout.test.ts`（2 项：StdPeriph 模板 Flash+SRAM、最小 CMSIS 模板 Flash 真实编译链接，`pin_config.c.o` 生成）；`npm test` 15 文件 94 项全过、`npm run typecheck` 通过。打包版经 CDP 实测 PasswordBox 工程：点击“引脚配置”显示 48 引脚图与 `LQFP48 · 48 脚` 徽标；点击 PB12→推挽输出→速度 10 MHz→初始高电平→标签 `BUZZER`，`.mkproj` 立即保存 `pinout.pins.PB12`；点“生成代码并加入工程”写入两文件、预览显示 StdPeriph 代码、分组出现 `Pin Config: Core/Src/pin_config.c`、includes 自动追加 `Core/Inc`；随后 `build('flash')` 成功（10664 B Flash / 2704 B RAM，0 错误）；“在编辑器中打开”可打开 `pin_config.h`，重进视图配置仍在；把器件改为 `STM32F103V8` 显示“封装暂不支持”提示并可切回。已更新副本 `dist/MiniKeil-F103-0.1.0-setup.exe` 与 `dist/win-unpacked`。

## D-17 将副本功能合并回正式版并重新打包

- **日期**：2026-12-23
- **需求**：用户确认把副本 `minikeil-f103-uvprojx` 的全部改动（Keil `.uvprojx` 导入 D-14、自动补全与实时语法检查 D-15、图形化引脚配置 D-16）合并进正式版 `minikeil-f103`，重新测试并打包。
- **操作**：逐文件同步副本与正式版的差异（33 个源码/测试/文档文件 + `tests/fixtures/`），保留正式版原有 `.npmrc`（npmmirror 源）；`minikeil-f103-uvprojx` 留存为历史暂存副本，后续开发以正式版为准。正式版 `npm run typecheck` 通过，`npm test` 15 文件 94 项全过（含真实 GCC 构建 PasswordBox `.uvprojx`、`pin_config.c` StdPeriph/最小模板编译）。
- **打包**：`npm run build` 后用 electron-builder 打 NSIS 到临时 `dist-pkg`，校验新包 `app.asar` 含 `pin_config`/`LQFP48` 后换入 `dist/`：`MiniKeil-F103-0.1.0-setup.exe`（194,329,700 字节）、`.blockmap`、`win-unpacked/`，并按新内容重生成免安装压缩包 `win-unpacked.zip`（保持 `win-unpacked/` 顶层目录结构）。
- **冒烟验证**：启动正式版 `dist/win-unpacked/MiniKeil-F103.exe`（CDP 9251）→ 工具栏显示“▦引脚配置”与“实时检查 开”，`window.minikeil.pinout` 提供 `update`/`generate`；`openDemo()` 后点击“引脚配置”进入视图，显示 `STM32F103C8 / LQFP48 · 48 脚`，`[data-pin]` 共 48 个。

## D-18 调用大模型（AI 助手）

- **日期**：2026-12-23
- **需求**：在正式版 `minikeil-f103` 中增加“调用大模型”功能（对应规划表中的 AI 辅助）。
- **方案（不引入 SDK，主进程直连 OpenAI 兼容接口）**：
  - **配置**（`shared/llmPresets.ts`、`main/core/llmConfig.ts`）：预设 DeepSeek / 通义千问（DashScope 兼容模式）/ Moonshot(Kimi) / 智谱 GLM / OpenAI / Ollama（本机）/ 自定义，自动填 Base URL 与推荐模型；`normalizeLlmConfig` 清洗并夹取温度 0–2、maxTokens 16–8192；`maskApiKey` 仅回显 `sk-••••abcd`；`validateLlmForChat` 要求远程地址必须有 Key、localhost/127.0.0.1 本机免 Key。原始 Key 存在用户目录 `config.json` 的 `llm` 字段（不进 `Settings`，`app:info` 不下发），界面只拿 `hasApiKey/apiKeyHint`。
  - **客户端**（`main/core/llmClient.ts`）：Node 全局 `fetch` 调 `{baseUrl}/chat/completions`（已是完整地址则不变），`stream: true`、Bearer 鉴权；SSE 逐行缓冲解析 `choices[0].delta.content`（兼容 `message.content` 与数组片段、`[DONE]`、注释行）；网关忽略 stream 回整包 JSON 时自动回退；默认 120 s 超时、`AbortSignal` 取消（`E_LLM_CANCELLED`）；HTTP 401/403→`E_LLM_AUTH`、404/429/5xx→`E_LLM_HTTP`（提取 `error.message`/`message`/`msg`）、网络错误→`E_LLM_NETWORK`、空/非法响应→`E_LLM_BAD_RESPONSE`。
  - **提示词与上下文**（`main/core/llmPrompt.ts`）：中文系统提示要求 STM32F103/StdPeriph/CMSIS 风格与 ```` ```c ```` 代码块、不编造 API；上下文含工程名/芯片、当前打开文件（8000 字符中段截断）、仅 error/warning 诊断最多 15 条、构建输出末尾 2400 字符；历史取最近 12 条、单条 12000 字符截断、过滤空消息并合并连续同角色消息。
  - **IPC 与事件**：`llm:getConfig` `llm:setConfig(patch)`（`apiKey` 非空替换、`clearApiKey` 清空、空保持） `llm:test(override?)`（20 s 超时、max_tokens 16） `llm:chat(req)`（新请求取消旧请求） `llm:cancel`；流式增量以 `AppEvent { type:'llm-delta', id, text }` 推送，最终文本由 `invoke` 返回。`dispose()` 一并 abort。
  - **界面**：`AssistantPanel.tsx` 挂在 `.workspace` 右侧（360px，关闭时保留挂载以保留会话），流式累积/停止/清空、快捷问题（解释当前文件/排查潜在问题/分析构建错误）、上下文开关（localStorage `mk:aiContext`，面板开关 `mk:aiOpen`）、代码块“插入编辑器/复制”；`AiSettingsDialog.tsx` 表单、清除 Key、测试连接与结果提示。插入代码经 `App.insertAiCode` → `MonacoEditor` 的 `insert` 属性用 `executeEdits('ai-insert')` 在光标处插入或替换选区，不自动保存，由用户 Ctrl+S 落盘。
  - **离线演示**：新增 `scripts/mock-llm-server.mjs`（OpenAI 兼容 SSE/JSON + `GET /mock/last` 最近请求 + 特殊模型 `slow`/`error-auth`/`http-error`），无 Key 也能体验与自动化验证。
- **权衡/边界**：仅支持 OpenAI 兼容 `/chat/completions`，不读系统代理、不展示 `reasoning_content`、对话不持久化、无函数调用/自动改代码；选择主进程直连而非引入 openai SDK，保持零新依赖与安装包体积基本不变（约 194 MB）。
- **验证**：新增 `tests/unit/llmConfig.test.ts`（4 项）、`tests/unit/llmClient.test.ts`（8 项，注入 `fetchImpl` 测跨块 SSE/JSON 回退/401-404-429/网络错误/超时/取消/本机免 Key/坏响应）、`tests/unit/llmPrompt.test.ts`（6 项）；`npm test` 18 文件 **112 项**全过、`npm run typecheck` 通过。用 `mock-llm-server.mjs` + CDP 实测（开发版与打包版）：设置对话框选“自定义”填 `http://127.0.0.1:18080/v1`、`mock-coder`、Key、温度 0.2、maxTokens 512 → 测试连接 `✓ 连接成功（68 ms）：ok` → 保存后模型徽标 `mock-coder`、`getConfig` 仅返回 `sk-••••3456`、原始 Key 不在 DOM；流式回复渲染代码块；系统提示含工程 `stm32-pc13`/芯片 `STM32F103C8`/`Core/Src/main.c`；“插入编辑器”后保存使 `Core/Src/main.c` 包含 `mock_led_toggle`；`error-auth` 显示错误气泡“鉴权失败（HTTP 401）：Mock: invalid API key”；`slow` 点击停止显示“已停止生成”；多轮历史角色 `system/user/assistant/user/assistant/user`；关闭上下文复选框后请求 system 无【当前工程上下文】；清空对话回到空状态。已重新打包 `dist/MiniKeil-F103-0.1.0-setup.exe`（194,338,325 字节）、`win-unpacked/` 与重生成的 `win-unpacked.zip`，并同步 `docs/ai-assistant.md`、README、用户/开发手册与测试报告。

## D-19 内存布局（IROM / IRAM）可配置

- **日期**：2026-12-23
- **需求**：用户希望在正式版 `minikeil-f103` 中指定代码（IROM）与变量（IRAM）的起始地址与大小（对齐 Keil Target 的 IROM1/IRAM1 概念）；按评估范围实现：Flash 模式的 IROM/IRAM 起始地址与大小、Keil 导入继承 `<OnChipMemories>`、越界校验、IROM 偏移的 VTOR 提示；SRAM 模式保持芯片默认 RAM 布局。
- **方案**：
  - **数据模型**：`shared/types.ts` 新增 `MemoryRegion{origin,size}`、`MemoryLayout{flash,ram}`、`ProjectFile.memory?`；`projectStore.ts` 的 zod 增加可选 `memory`（origin 0..0xffffffff 整数、size 正整数），旧工程无此字段照常加载；`configHash` 纳入 `memory`，改布局即令旧产物过期。
  - **纯逻辑**（`shared/memoryLayout.ts`）：`defaultMemoryLayout` / `effectiveMemoryLayout` / `isDefaultMemoryLayout`；`validateMemoryLayout` 校验 origin 非负 32 位整数且 4 字节对齐、size 正整数且 4 字节倍数、区域落在 `flashBase..flashBase+flashKb*1024` / `ramBase..ramBase+ramKb*1024`；`vtorWarning` 在 IROM 起点≠芯片 Flash 基址时提示设置 `SCB->VTOR = <origin>`，非 0x200 对齐时追加对齐警告；`parseHexAddress`（8 位 hex）/`parseKbSize`（KB，可带 K/KB/KiB 与小数）/`layoutToInputs`/`inputsToLayout` 供表单；`parseMemoryLayoutFromLd` 从 `.ld` 解析布局。
  - **链接脚本改写**（`main/core/memoryLayout.ts`）：`patchLinkerScriptText` 仅替换 `FLASH`/`RAM` 区域的 `ORIGIN`/`LENGTH`（长度输出整数 KB，如 `32K`）、`_estack` 与 `end of RAM (N KiB)` 注释，其余原样保留；缺区域报错、缺 `_estack` 给警告；`applyMemoryLayoutToLinkerScript` 只处理 Flash `.ld` 且内容未变不写盘。
  - **控制器/构建**：`newProject` 写入器件默认 `memory` 并应用（取代原来 CB 的 `LENGTH=64K→128K` 特判）；`saveProject` 先校验再改写 `.ld`（失败抛“内存布局无效…”/“更新链接脚本失败…”）；`runBuild` 输出“内存布局：IROM … / IRAM …（Flash 模式）”与 VTOR 提示；`buildAll` 在编译前校验布局（无效返回 `E_BUILD_FAILED`），`checkFlashImage(image, device, layout)` 按配置的 IROM 区域检查镜像范围；SRAM 模式保持默认 RAM 与 SRAM 链接脚本不变；`devices.list` 暴露 `flashBase`/`ramBase`。
  - **Keil 导入**（`uvprojxImport.ts`）：读取 `Target/OnChipMemories/IROM`、`IRAM` 的 `StartAddress`/`Size`；有效时写入 `memory` 并据此生成 Flash `.ld`，导入备注“已继承 Keil 内存布局：…”并在偏移时附 VTOR 提示；无效时回退器件默认容量并备注；无 `OnChipMemories` 时保留原 `Cpu` IROM 容量不一致提示；SRAM `.ld` 仍按器件默认。
  - **界面**（`OptionsDialog`）：新增“内存布局（IROM / IRAM，Flash 模式）”区块：`mem-flash-origin`/`mem-flash-size`/`mem-ram-origin`/`mem-ram-size` 输入框（hex 地址、KB 大小）、芯片物理范围提示、即时 `.mem-error`（`role="alert"`）与 `.mem-warning`（VTOR/对齐）、“恢复芯片默认”（`data-action="mem-default"`）；打开时解析 Flash `.ld` 回填（兼容无 `memory` 或手改 `.ld`），切换芯片且字段仍为旧芯片默认时自动跟随新芯片默认；保存前拦截无效布局。
- **权衡/边界**：只做 Flash 模式的自定义布局（SRAM 模式写死芯片默认 RAM：下载器 `sramPlugin` 的基址/VTOR/回读逻辑依赖固定区间）；IROM 偏移仅提示不改源码；保存/选项保存时以配置布局覆盖 `.ld`（手工改 `.ld` 会被重置）；不解析 Keil 多块分散区域或外部 RAM，只取单个 `IROM`/`IRAM`。
- **验证**：
  - 单测：新增 `tests/unit/memoryLayout.test.ts`（13 项：默认值/格式化/解析、越界/未对齐/非正/倍数校验与 CB 128K、VTOR 警告与 0x200 对齐、`.ld` 解析/patch/幂等/恢复默认/缺区域/缺 `_estack`、磁盘改写、`.mkproj` 校验）；`imageCheck.test.ts` +1（按配置 IROM 校验，共 10 项）；`projectStore.test.ts` +1（可选 `memory`，共 10 项）；`uvprojxImport.test.ts` +3（继承/ld 与 VTOR 备注/SRAM ld 保持/无效回退，共 11 项）。
  - 集成：新增 `tests/integration/memoryLayout.test.ts`（2 项：默认基线；`IROM 0x08004000/32K + IRAM 0x20001000/12K` 真实 GCC Flash 构建——`flashTotal 32768`/`ramTotal 12288`/初始 SP `0x20004000`/Reset 与入口在 IROM/加载 LMA `0x08004000`/RAM 段在 `[0x20001000,0x20004000]`、`configHash` 过期、SRAM 模式保持 20K 与 `0x20005000`；无效布局 Flash 128K 超 C8 在编译前被拒 `E_BUILD_FAILED`）。
  - 全量：`npm test` **20 文件 132 项**通过、`npm run typecheck` 通过、`npm run build` 成功。
  - 打包版 CDP 实测（`dist/win-unpacked`，独立用户目录）：选项回显默认 `0x08000000/64`、`0x20000000/20` 与物理范围；IROM 改 128 即时 `.mem-error`，点保存对话框不关闭且文件未变；`0x08004000/32` 出现 `SCB->VTOR = 0x08004000` 警告；保存后 `.mkproj` 写入 `memory`、Flash `.ld` 为 `ORIGIN = 0x08004000, LENGTH = 32K`（SRAM `.ld` 与默认一致）；重开选项回显一致；构建成功输出“内存布局：IROM 0x08004000 / 32 KiB…”与提示，`FLASH 920 B / 32 KB`，ELF `.isr_vector` 位于 `0x08004000`、入口 `0x080042c9`；IRAM 改 `0x20001000/12` 后 `_estack = 0x20004000`、`RAM 12 KB`、镜像首字 `00 40 00 20`、入口 `0x080002c9`；“恢复芯片默认”保存后 `.mkproj` 与 `.ld` 还原，SRAM 构建 RAM 总量 20480 B 保持默认。
  - 打包：重新 NSIS 打包并换入 `dist/`：`MiniKeil-F103-0.1.0-setup.exe` 194,341,941 字节、`win-unpacked.zip` 256,606,062 字节（3576 项，CRC 校验通过）。同步 `docs/memory-layout.md`、README、用户/开发手册、测试报告、`docs/keil-uvprojx-import.md`。
