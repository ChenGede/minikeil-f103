#ifndef __STORAGE_H
#define __STORAGE_H

#include "stm32f10x.h"

#define STORAGE_PIN_LEN     4
#define STORAGE_RECORD_ADDR 0x00000000UL

typedef struct
{
  uint8_t pin[STORAGE_PIN_LEN];
  uint8_t failCount;
  uint8_t flashOk;       /* 1: W25Q detected and usable */
  uint8_t usingDefault;  /* 1: no valid record, default PIN loaded */
} StorageData;

void Storage_Init(StorageData *data);
uint8_t Storage_Save(const StorageData *data);
void Storage_ResetDefault(StorageData *data);

#endif /* __STORAGE_H */
