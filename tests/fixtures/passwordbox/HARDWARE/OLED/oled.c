#include "oled.h"
#include "oledfont.h"
#include "delay.h"
#include <string.h>

#define OLED_SCL_PORT   GPIOB
#define OLED_SCL_PIN    GPIO_Pin_6
#define OLED_SDA_PORT   GPIOB
#define OLED_SDA_PIN    GPIO_Pin_7

#define SCL_HIGH()      GPIO_SetBits(OLED_SCL_PORT, OLED_SCL_PIN)
#define SCL_LOW()       GPIO_ResetBits(OLED_SCL_PORT, OLED_SCL_PIN)
#define SDA_HIGH()      GPIO_SetBits(OLED_SDA_PORT, OLED_SDA_PIN)
#define SDA_LOW()       GPIO_ResetBits(OLED_SDA_PORT, OLED_SDA_PIN)

/* One byte per column, bit0 = top pixel of the page. 8 pages x 128 columns. */
static uint8_t s_fb[8][128];

static void I2C_Start(void)
{
  SDA_HIGH();
  SCL_HIGH();
  Delay_Us(1);
  SDA_LOW();
  Delay_Us(1);
  SCL_LOW();
  Delay_Us(1);
}

static void I2C_Stop(void)
{
  SDA_LOW();
  Delay_Us(1);
  SCL_HIGH();
  Delay_Us(1);
  SDA_HIGH();
  Delay_Us(1);
}

static void I2C_WriteByte(uint8_t byte)
{
  uint8_t i;

  for (i = 0; i < 8; i++)
  {
    if (byte & 0x80)
    {
      SDA_HIGH();
    }
    else
    {
      SDA_LOW();
    }
    Delay_Us(1);
    SCL_HIGH();
    Delay_Us(1);
    SCL_LOW();
    Delay_Us(1);
    byte <<= 1;
  }

  /* Release SDA and clock the ACK bit (ACK is ignored). */
  SDA_HIGH();
  Delay_Us(1);
  SCL_HIGH();
  Delay_Us(1);
  SCL_LOW();
  Delay_Us(1);
}

static void OLED_WriteCommands(const uint8_t *cmds, uint16_t len)
{
  uint16_t i;

  I2C_Start();
  I2C_WriteByte(OLED_I2C_ADDR);
  I2C_WriteByte(0x00);          /* control byte: Co=0, D/C#=0, command stream */
  for (i = 0; i < len; i++)
  {
    I2C_WriteByte(cmds[i]);
  }
  I2C_Stop();
}

static void OLED_WritePageData(uint8_t page, const uint8_t *data, uint16_t len)
{
  uint16_t i;

  I2C_Start();
  I2C_WriteByte(OLED_I2C_ADDR);
  I2C_WriteByte(0x00);
  I2C_WriteByte((uint8_t)(0xB0 + page));
  I2C_WriteByte(0x00);
  I2C_WriteByte(0x10);
  I2C_Stop();

  I2C_Start();
  I2C_WriteByte(OLED_I2C_ADDR);
  I2C_WriteByte(0x40);          /* control byte: data stream */
  for (i = 0; i < len; i++)
  {
    I2C_WriteByte(data[i]);
  }
  I2C_Stop();
}

void OLED_Init(void)
{
  GPIO_InitTypeDef gpio;
  static const uint8_t init_cmds[] =
  {
    0xAE,             /* display off */
    0x40,             /* start line 0 */
    0x81, 0xCF,       /* contrast */
    0xA1,             /* segment remap */
    0xC8,             /* COM scan direction remapped */
    0xA6,             /* normal display */
    0xA8, 0x3F,       /* multiplex ratio 1/64 */
    0xD3, 0x00,       /* display offset 0 */
    0xD5, 0x80,       /* clock divide ratio */
    0xD9, 0xF1,       /* pre-charge period */
    0xDA, 0x12,       /* COM pins configuration */
    0xDB, 0x40,       /* VCOMH deselect level */
    0x20, 0x02,       /* page addressing mode */
    0x8D, 0x14,       /* charge pump enable */
    0xA4,             /* resume from RAM content */
    0xAF              /* display on */
  };

  RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOB, ENABLE);

  gpio.GPIO_Pin = OLED_SCL_PIN | OLED_SDA_PIN;
  gpio.GPIO_Mode = GPIO_Mode_Out_OD;
  gpio.GPIO_Speed = GPIO_Speed_50MHz;
  GPIO_Init(GPIOB, &gpio);

  SCL_HIGH();
  SDA_HIGH();
  Delay_Ms(100);

  OLED_WriteCommands(init_cmds, (uint16_t)sizeof(init_cmds));
  OLED_Clear();
  OLED_Flush();
}

void OLED_Clear(void)
{
  memset(s_fb, 0, sizeof(s_fb));
}

void OLED_Print(uint8_t x, uint8_t page, const char *str, uint8_t big)
{
  uint8_t c;
  uint8_t i;
  uint8_t ch;

  if (page >= 8)
  {
    return;
  }

  while (*str != '\0')
  {
    ch = (uint8_t)*str;
    if ((ch < 32) || (ch > 126))
    {
      ch = 32;
    }
    c = (uint8_t)(ch - 32);

    if (big)
    {
      if (page + 1 >= 8)
      {
        return;
      }
      for (i = 0; i < 8; i++)
      {
        if ((uint16_t)x + i < 128)
        {
          s_fb[page][x + i] = F8X16[c * 16 + i];
          s_fb[page + 1][x + i] = F8X16[c * 16 + 8 + i];
        }
      }
      x = (uint8_t)(x + 8);
    }
    else
    {
      for (i = 0; i < 6; i++)
      {
        if ((uint16_t)x + i < 128)
        {
          s_fb[page][x + i] = F6x8[c][i];
        }
      }
      x = (uint8_t)(x + 6);
    }

    if (x >= 128)
    {
      break;
    }
    str++;
  }
}

void OLED_Flush(void)
{
  uint8_t page;

  for (page = 0; page < 8; page++)
  {
    OLED_WritePageData(page, s_fb[page], 128);
  }
}
