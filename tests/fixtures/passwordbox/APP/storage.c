#include "storage.h"
#include "w25q.h"
#include <string.h>

#define STORAGE_RECORD_LEN   16
#define STORAGE_MAGIC_0      'P'
#define STORAGE_MAGIC_1      'B'
#define STORAGE_MAGIC_2      'O'
#define STORAGE_MAGIC_3      'X'
#define STORAGE_DEFAULT_FAIL 0

static uint32_t Storage_Checksum(const uint8_t *buf)
{
  uint32_t sum = 0x5A5A1234UL;
  uint8_t i;

  for (i = 0; i < 12; i++)
  {
    sum = (sum << 5) ^ (sum >> 27) ^ (uint32_t)buf[i];
  }
  return sum;
}

static void Storage_BuildRecord(const StorageData *data, uint8_t *buf)
{
  uint32_t sum;
  uint8_t i;

  buf[0] = STORAGE_MAGIC_0;
  buf[1] = STORAGE_MAGIC_1;
  buf[2] = STORAGE_MAGIC_2;
  buf[3] = STORAGE_MAGIC_3;
  for (i = 0; i < STORAGE_PIN_LEN; i++)
  {
    buf[4 + i] = data->pin[i];
  }
  buf[8] = data->failCount;
  buf[9] = 0;
  buf[10] = 0;
  buf[11] = 0;

  sum = Storage_Checksum(buf);
  buf[12] = (uint8_t)(sum);
  buf[13] = (uint8_t)(sum >> 8);
  buf[14] = (uint8_t)(sum >> 16);
  buf[15] = (uint8_t)(sum >> 24);
}

static uint8_t Storage_ParseRecord(const uint8_t *buf, StorageData *data)
{
  uint32_t stored;
  uint32_t calc;
  uint8_t i;

  if ((buf[0] != STORAGE_MAGIC_0) || (buf[1] != STORAGE_MAGIC_1) ||
      (buf[2] != STORAGE_MAGIC_2) || (buf[3] != STORAGE_MAGIC_3))
  {
    return 0;
  }

  stored = ((uint32_t)buf[12]) |
           ((uint32_t)buf[13] << 8) |
           ((uint32_t)buf[14] << 16) |
           ((uint32_t)buf[15] << 24);
  calc = Storage_Checksum(buf);
  if (stored != calc)
  {
    return 0;
  }

  for (i = 0; i < STORAGE_PIN_LEN; i++)
  {
    if (buf[4 + i] > 9)
    {
      return 0;
    }
    data->pin[i] = buf[4 + i];
  }
  data->failCount = buf[8];
  return 1;
}

void Storage_Init(StorageData *data)
{
  uint8_t buf[STORAGE_RECORD_LEN];
  uint32_t id;

  memset(data, 0, sizeof(StorageData));

  /* Default PIN: 1-2-3-4 */
  data->pin[0] = 1;
  data->pin[1] = 2;
  data->pin[2] = 3;
  data->pin[3] = 4;
  data->failCount = STORAGE_DEFAULT_FAIL;
  data->usingDefault = 1;

  /* 0x000000 / 0xFFFFFF means MISO is stuck low / high, flash not present. */
  id = W25Q_ReadID();
  data->flashOk = ((id != 0x000000UL) && (id != 0xFFFFFFUL) && (id != 0xFFFFFFFFUL)) ? 1 : 0;
  if (!data->flashOk)
  {
    return;
  }

  W25Q_Read(buf, STORAGE_RECORD_ADDR, STORAGE_RECORD_LEN);
  if (Storage_ParseRecord(buf, data))
  {
    data->usingDefault = 0;
    if (data->failCount > 3)
    {
      data->failCount = 3;
    }
    return;
  }

  /* First boot or corrupted record: save default PIN. */
  data->failCount = 0;
  data->usingDefault = 1;
  (void)Storage_Save(data);
}

uint8_t Storage_Save(const StorageData *data)
{
  uint8_t buf[STORAGE_RECORD_LEN];

  if (!data->flashOk)
  {
    return 0;
  }

  Storage_BuildRecord(data, buf);
  return W25Q_WriteAll(buf, STORAGE_RECORD_ADDR, STORAGE_RECORD_LEN);
}

void Storage_ResetDefault(StorageData *data)
{
  data->pin[0] = 1;
  data->pin[1] = 2;
  data->pin[2] = 3;
  data->pin[3] = 4;
  data->failCount = 0;
  data->usingDefault = 1;
  (void)Storage_Save(data);
}
