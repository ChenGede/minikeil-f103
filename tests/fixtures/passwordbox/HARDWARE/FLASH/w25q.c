#include "w25q.h"
#include "delay.h"

#define W25Q_CMD_WRITE_ENABLE    0x06
#define W25Q_CMD_READ_STATUS1    0x05
#define W25Q_CMD_READ_DATA       0x03
#define W25Q_CMD_PAGE_PROGRAM    0x02
#define W25Q_CMD_SECTOR_ERASE    0x20
#define W25Q_CMD_JEDEC_ID        0x9F

#define W25Q_CS_LOW()    GPIO_ResetBits(GPIOA, GPIO_Pin_4)
#define W25Q_CS_HIGH()   GPIO_SetBits(GPIOA, GPIO_Pin_4)

static uint8_t W25Q_SendByte(uint8_t byte)
{
  while (SPI_I2S_GetFlagStatus(SPI1, SPI_I2S_FLAG_TXE) == RESET)
  {
  }
  SPI_I2S_SendData(SPI1, byte);

  while (SPI_I2S_GetFlagStatus(SPI1, SPI_I2S_FLAG_RXNE) == RESET)
  {
  }
  return (uint8_t)SPI_I2S_ReceiveData(SPI1);
}

static void W25Q_WriteEnable(void)
{
  W25Q_CS_LOW();
  W25Q_SendByte(W25Q_CMD_WRITE_ENABLE);
  W25Q_CS_HIGH();
}

void W25Q_Init(void)
{
  GPIO_InitTypeDef gpio;
  SPI_InitTypeDef spi;

  RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOA | RCC_APB2Periph_SPI1, ENABLE);

  /* PA4: chip select, software controlled */
  gpio.GPIO_Pin = GPIO_Pin_4;
  gpio.GPIO_Mode = GPIO_Mode_Out_PP;
  gpio.GPIO_Speed = GPIO_Speed_50MHz;
  GPIO_Init(GPIOA, &gpio);
  W25Q_CS_HIGH();

  /* PA5: SCK, PA7: MOSI */
  gpio.GPIO_Pin = GPIO_Pin_5 | GPIO_Pin_7;
  gpio.GPIO_Mode = GPIO_Mode_AF_PP;
  gpio.GPIO_Speed = GPIO_Speed_50MHz;
  GPIO_Init(GPIOA, &gpio);

  /* PA6: MISO */
  gpio.GPIO_Pin = GPIO_Pin_6;
  gpio.GPIO_Mode = GPIO_Mode_IN_FLOATING;
  GPIO_Init(GPIOA, &gpio);

  SPI_StructInit(&spi);
  spi.SPI_Direction = SPI_Direction_2Lines_FullDuplex;
  spi.SPI_Mode = SPI_Mode_Master;
  spi.SPI_DataSize = SPI_DataSize_8b;
  spi.SPI_CPOL = SPI_CPOL_High;
  spi.SPI_CPHA = SPI_CPHA_2Edge;
  spi.SPI_NSS = SPI_NSS_Soft;
  spi.SPI_BaudRatePrescaler = SPI_BaudRatePrescaler_8;   /* 72 / 8 = 9 MHz */
  spi.SPI_FirstBit = SPI_FirstBit_MSB;
  spi.SPI_CRCPolynomial = 7;
  SPI_Init(SPI1, &spi);

  SPI_Cmd(SPI1, ENABLE);
}

uint32_t W25Q_ReadID(void)
{
  uint32_t id;
  uint8_t b0;
  uint8_t b1;
  uint8_t b2;

  W25Q_CS_LOW();
  W25Q_SendByte(W25Q_CMD_JEDEC_ID);
  b0 = W25Q_SendByte(0xFF);
  b1 = W25Q_SendByte(0xFF);
  b2 = W25Q_SendByte(0xFF);
  W25Q_CS_HIGH();

  id = ((uint32_t)b0 << 16) | ((uint32_t)b1 << 8) | b2;
  return id;
}

uint8_t W25Q_WaitBusy(uint32_t timeout_ms)
{
  uint32_t start = Delay_GetTick();
  uint8_t status;

  while (1)
  {
    W25Q_CS_LOW();
    W25Q_SendByte(W25Q_CMD_READ_STATUS1);
    status = W25Q_SendByte(0xFF);
    W25Q_CS_HIGH();

    if ((status & 0x01) == 0)
    {
      return 1;
    }
    if ((uint32_t)(Delay_GetTick() - start) >= timeout_ms)
    {
      return 0;
    }
  }
}

uint8_t W25Q_SectorErase(uint32_t addr)
{
  W25Q_WriteEnable();

  W25Q_CS_LOW();
  W25Q_SendByte(W25Q_CMD_SECTOR_ERASE);
  W25Q_SendByte((uint8_t)(addr >> 16));
  W25Q_SendByte((uint8_t)(addr >> 8));
  W25Q_SendByte((uint8_t)addr);
  W25Q_CS_HIGH();

  return W25Q_WaitBusy(1000);
}

uint8_t W25Q_PageWrite(const uint8_t *buf, uint32_t addr, uint16_t len)
{
  uint16_t i;

  if ((len == 0) || (len > 256))
  {
    return 0;
  }

  W25Q_WriteEnable();

  W25Q_CS_LOW();
  W25Q_SendByte(W25Q_CMD_PAGE_PROGRAM);
  W25Q_SendByte((uint8_t)(addr >> 16));
  W25Q_SendByte((uint8_t)(addr >> 8));
  W25Q_SendByte((uint8_t)addr);
  for (i = 0; i < len; i++)
  {
    W25Q_SendByte(buf[i]);
  }
  W25Q_CS_HIGH();

  return W25Q_WaitBusy(200);
}

/* Erase the sector containing addr, program len bytes (<=256) and verify. */
uint8_t W25Q_WriteAll(const uint8_t *buf, uint32_t addr, uint16_t len)
{
  uint8_t verify[32];
  uint16_t i;

  if ((len == 0) || (len > sizeof(verify)))
  {
    return 0;
  }

  if (!W25Q_SectorErase(addr & 0xFFFFF000UL))
  {
    return 0;
  }
  if (!W25Q_PageWrite(buf, addr, len))
  {
    return 0;
  }

  W25Q_Read(verify, addr, len);
  for (i = 0; i < len; i++)
  {
    if (verify[i] != buf[i])
    {
      return 0;
    }
  }
  return 1;
}

void W25Q_Read(uint8_t *buf, uint32_t addr, uint16_t len)
{
  uint16_t i;

  W25Q_CS_LOW();
  W25Q_SendByte(W25Q_CMD_READ_DATA);
  W25Q_SendByte((uint8_t)(addr >> 16));
  W25Q_SendByte((uint8_t)(addr >> 8));
  W25Q_SendByte((uint8_t)addr);
  for (i = 0; i < len; i++)
  {
    buf[i] = W25Q_SendByte(0xFF);
  }
  W25Q_CS_HIGH();
}
