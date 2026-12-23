#ifndef __OLED_H
#define __OLED_H

#include "stm32f10x.h"

/* 0.96 inch 128x64 OLED, 4-pin I2C module (SSD1306 compatible)
     VCC -> 3.3V
     GND -> GND
     SCL -> PB6
     SDA -> PB7
   Most modules use address 0x3C (8-bit write address 0x78).
   If the screen stays dark, try 0x7A (7-bit address 0x3D). */
#define OLED_I2C_ADDR   0x78

void OLED_Init(void);
void OLED_Clear(void);
void OLED_Print(uint8_t x, uint8_t page, const char *str, uint8_t big);
void OLED_Flush(void);

#endif /* __OLED_H */
