#ifndef __W25Q_H
#define __W25Q_H

#include "stm32f10x.h"

/* W25Qxx SPI Flash on SPI1:
     CS  -> PA4
     CLK -> PA5
     DI  -> PA7 (MOSI)
     DO  -> PA6 (MISO)
   VCC -> 3.3V only. */
void W25Q_Init(void);
uint32_t W25Q_ReadID(void);
uint8_t W25Q_WaitBusy(uint32_t timeout_ms);
uint8_t W25Q_SectorErase(uint32_t addr);
uint8_t W25Q_PageWrite(const uint8_t *buf, uint32_t addr, uint16_t len);
uint8_t W25Q_WriteAll(const uint8_t *buf, uint32_t addr, uint16_t len);
void W25Q_Read(uint8_t *buf, uint32_t addr, uint16_t len);

#endif /* __W25Q_H */
