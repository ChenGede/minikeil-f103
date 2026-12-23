# 图形化引脚配置（Pinout）

MiniKeil-F103 提供一个类似 CubeMX Pinout 的图形化引脚配置视图：在芯片封装图上点击引脚，选择功能、速度和标签，一键生成 `pin_config.h` / `pin_config.c` 并加入工程。

## 打开方式

- 工具栏右侧 **引脚配置** 按钮（打开工程后可用）；或
- 菜单 **视图 → 图形化引脚配置**；或
- 菜单 **工程 → 图形化引脚配置…**。

当前支持：**STM32F103C 系列（LQFP48，如 C8/CB）** 与 **STM32F103R 系列（LQFP64，如 R8/RB）**；其它封装（T/V/Z）会提示暂不支持。引脚配置保存在 `.mkproj` 的 `pinout.pins` 字段，切换文件或重开软件后自动恢复。

## 使用步骤

1. 在芯片图上点击要用的引脚（例如 Blue Pill 的 PB12）。右侧显示引脚号、名称和功能面板；
2. 选择功能：
   - **GPIO 输出**：推挽输出、开漏输出（可选 2 / 10 / 50 MHz 速度与初始电平 低/高）；
   - **GPIO 输入**：浮空、上拉、下拉；
   - **模拟**：模拟输入（ADC 用）；
   - **复用功能**：复用推挽、复用开漏（可再在“复用信号”下拉中标注如 `USART1_TX`、`I2C1_SCL`，选择后自动切换 AF_PP / AF_OD）；
   - **未配置（复位）**：该引脚不生成任何初始化代码。
3. 可选填写 **引脚标签**（C 标识符，例如 `BUZZER`、`LED`），生成头文件时会给出 `BUZZER_PORT GPIOB` 与 `BUZZER_PIN GPIO_Pin_12` 宏；
4. 配置自动保存到 `.mkproj`；点 **预览代码** 只在下方面板预览，点 **生成代码并加入工程** 会写入 `Core/Inc/pin_config.h` 与 `Core/Src/pin_config.c`，把 `Core/Src/pin_config.c` 加入工程分组 `Pin Config`（若工程 include 目录里没有 `Core/Inc` 会自动补上）；
5. 在 `main()` 初始化阶段调用一次 `pin_config_init()`，例如：

```c
#include "pin_config.h"
#include "stm32f10x.h"

int main(void)
{
    SystemInit();
    pin_config_init();

    for (;;) {
        GPIO_ResetBits(BUZZER_PORT, BUZZER_PIN); /* PB12 拉低，低电平触发的蜂鸣器响 */
    }
}
```

## 生成的代码

- **StdPeriph 工程**（宏中含 `USE_STDPERIPH_DRIVER` 或 include 中有 `STM32F10x_StdPeriph_Driver/inc`）：
  `RCC_APB2PeriphClockCmd(...)` 使能已用 GPIO 端口时钟，逐引脚赋值 `GPIO_InitTypeDef` 并调用 `GPIO_Init`；输出模式在初始化前用 `GPIO_SetBits/ResetBits` 设置初始电平。
- **最小 CMSIS 寄存器工程**：直接写 `RCC->APB2ENR`、`GPIOx->CRL/CRH`、`GPIOx->BSRR`，不依赖标准外设库。
- 头文件包含 `void pin_config_init(void);` 与按标签生成的 `<LABEL>_PORT` / `<LABEL>_PIN` 宏（StdPeriph 模式 PIN 为 `GPIO_Pin_n`，寄存器模式为 `((uint16_t)0x....U)`）。
- 重新生成会**覆盖** `pin_config.c/.h` 的手工修改，请把手写逻辑放到其它文件。

## 特殊引脚提醒

选择下列引脚时右侧会显示黄色提醒，生成时也会在预览里给出警告：

- `PA13` / `PA14`：默认 SWD 调试（SWDIO/SWCLK），改成普通 IO 后 ST-Link 无法连接；只有保留为复用 `SWDIO`/`SWCLK` 时不警告。
- `PA15` / `PB3` / `PB4`：上电默认 JTAG（JTDI/JTDO/JNTRST），需先关闭 JTAG（AFIO 重映射）才能作普通 IO；**本工具不生成 AFIO 重映射与 SWJ 配置**。
- `PC13` / `PC14` / `PC15`：备份域/晶振引脚，驱动能力弱（PC13 常见为板载 LED）；PC14/PC15 默认接 32.768 kHz 晶振。
- `PD0` / `PD1`：默认主晶振（HSE）；作普通 IO 需 AFIO 的 PD01_REMAP（不生成）。
- `PB2`：BOOT1 启动模式脚。
- 选择带“需重映射”标记的复用信号时只配置引脚的复用模式，AFIO 重映射与外设自身初始化（时钟、波特率、使能等）仍需手工完成。

## 当前不包含

- 时钟树配置（RCC PLL/HCLK）与 SysTick/LSE 配置；
- 外设（USART/I2C/SPI/TIM/ADC 等）的初始化代码生成；
- 引脚复用重映射（AFIO_MAPR）与外部中断 EXTI 配置；
- 参数保存为多次可切换的配置方案（每个工程一份引脚配置）。

需要这些功能时可先在本视图配置 GPIO 引脚模式，再在 `main.c` 中补充外设初始化。
