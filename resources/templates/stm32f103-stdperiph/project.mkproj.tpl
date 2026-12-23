{
  "schemaVersion": 1,
  "name": "{{NAME}}",
  "device": "{{DEVICE}}",
  "groups": [
    {
      "name": "Core/Src",
      "files": [
        "Core/Src/main.c",
        "Core/Src/uart.c",
        "Core/Src/stm32f10x_it.c",
        "Core/Src/system_stm32f10x.c"
      ]
    },
    {
      "name": "Core/Startup",
      "files": [
        "Core/Startup/startup_stm32f10x_md.s"
      ]
    },
    {
      "name": "StdPeriph Driver",
      "files": [
        "Libraries/STM32F10x_StdPeriph_Driver/src/misc.c",
        "Libraries/STM32F10x_StdPeriph_Driver/src/stm32f10x_gpio.c",
        "Libraries/STM32F10x_StdPeriph_Driver/src/stm32f10x_rcc.c",
        "Libraries/STM32F10x_StdPeriph_Driver/src/stm32f10x_usart.c"
      ]
    },
    {
      "name": "CMSIS",
      "files": [
        "Libraries/CMSIS/CM3/CoreSupport/core_cm3.c"
      ]
    }
  ],
  "includes": [
    "Core/Inc",
    "Libraries/STM32F10x_StdPeriph_Driver/inc",
    "Libraries/CMSIS/CM3/CoreSupport",
    "Libraries/CMSIS/CM3/DeviceSupport/ST/STM32F10x"
  ],
  "defines": [
    "USE_STDPERIPH_DRIVER",
    "STM32F10X_MD"
  ],
  "linker": {
    "flash": "STM32F103C8_FLASH.ld",
    "sram": "STM32F103C8_SRAM.ld"
  },
  "cFlags": [
    "-std=gnu11",
    "-O2",
    "-g3",
    "-Wall",
    "-ffunction-sections",
    "-fdata-sections",
    "-fno-common"
  ],
  "ldFlags": [
    "-Wl,--gc-sections",
    "-Wl,--print-memory-usage",
    "-Wl,--no-warn-rwx-segments",
    "-specs=nano.specs"
  ],
  "output": {
    "name": "firmware",
    "dir": "build"
  },
  "download": {
    "mode": "flash",
    "probe": "stlink",
    "interface": "swd",
    "adapterSpeedKhz": 1000,
    "sramBoot": "debugger",
    "autoBuild": true
  }
}
