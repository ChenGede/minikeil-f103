#include "key.h"

#define KEY_DEBOUNCE_MS   15

static GPIO_TypeDef *s_key_port[3];
static uint16_t s_key_pin[3];
static const uint8_t s_key_event[3] = { KEY_EVENT_CONFIRM, KEY_EVENT_CANCEL, KEY_EVENT_LOCK };
static uint8_t s_key_stable[3];
static uint16_t s_key_count[3];

void Key_Init(void)
{
  GPIO_InitTypeDef gpio;

  RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOA | RCC_APB2Periph_GPIOB, ENABLE);

  s_key_port[0] = GPIOA;  s_key_pin[0] = GPIO_Pin_3;    /* KEY1 */
  s_key_port[1] = GPIOA;  s_key_pin[1] = GPIO_Pin_0;    /* KEY2 */
  s_key_port[2] = GPIOA;  s_key_pin[2] = GPIO_Pin_1;    /* KEY3 */

  gpio.GPIO_Mode = GPIO_Mode_IPU;
  gpio.GPIO_Speed = GPIO_Speed_2MHz;

  gpio.GPIO_Pin = GPIO_Pin_0 | GPIO_Pin_1 | GPIO_Pin_3;
  GPIO_Init(GPIOA, &gpio);

  s_key_stable[0] = 0;
  s_key_stable[1] = 0;
  s_key_stable[2] = 0;
  s_key_count[0] = 0;
  s_key_count[1] = 0;
  s_key_count[2] = 0;
}

uint8_t Key_Scan(void)
{
  uint8_t i;
  uint8_t pressed;

  for (i = 0; i < 3; i++)
  {
    /* Active low: pressed -> 1 */
    pressed = (GPIO_ReadInputDataBit(s_key_port[i], s_key_pin[i]) == Bit_RESET) ? 1 : 0;

    if (pressed == s_key_stable[i])
    {
      s_key_count[i] = 0;
    }
    else
    {
      s_key_count[i]++;
      if (s_key_count[i] >= KEY_DEBOUNCE_MS)
      {
        s_key_count[i] = 0;
        s_key_stable[i] = pressed;
        if (pressed)
        {
          return s_key_event[i];
        }
      }
    }
  }

  return KEY_EVENT_NONE;
}

uint8_t Key_ConfirmDown(void)
{
  return (GPIO_ReadInputDataBit(GPIOA, GPIO_Pin_3) == Bit_RESET) ? 1 : 0;
}
