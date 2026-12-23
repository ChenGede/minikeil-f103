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
        "Core/Src/system_stm32f1xx.c"
      ]
    },
    {
      "name": "Core/Startup",
      "files": [
        "Core/Startup/startup_stm32f103xb.s"
      ]
    }
  ],
  "includes": [
    "Core/Inc",
    "Drivers/CMSIS/Device/ST/STM32F1xx/Include",
    "Drivers/CMSIS/Include"
  ],
  "defines": [
    "STM32F103xB"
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
    "-Wextra",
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
