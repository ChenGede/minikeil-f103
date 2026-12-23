#include "encoder.h"

static uint8_t s_prev_state = 0;
static int8_t s_accum = 0;
static int8_t s_delta = 0;

/* index = (previous_state << 2) | current_state, state = (A << 1) | B */
static const int8_t s_enc_table[16] =
{
   0, -1,  1,  0,
   1,  0,  0, -1,
  -1,  0,  0,  1,
   0,  1, -1,  0
};

void Encoder_Init(void)
{
  GPIO_InitTypeDef gpio;
  uint8_t a;
  uint8_t b;

  RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOB, ENABLE);

  gpio.GPIO_Pin = ENCODER_A_PIN | ENCODER_B_PIN;
  gpio.GPIO_Mode = GPIO_Mode_IPU;
  gpio.GPIO_Speed = GPIO_Speed_2MHz;
  GPIO_Init(GPIOB, &gpio);

  a = (GPIO_ReadInputDataBit(ENCODER_A_PORT, ENCODER_A_PIN) == Bit_SET) ? 1 : 0;
  b = (GPIO_ReadInputDataBit(ENCODER_B_PORT, ENCODER_B_PIN) == Bit_SET) ? 1 : 0;
  s_prev_state = (uint8_t)((a << 1) | b);
  s_accum = 0;
  s_delta = 0;
}

void Encoder_Scan(void)
{
  uint8_t a;
  uint8_t b;
  uint8_t state;
  int8_t change;

  a = (GPIO_ReadInputDataBit(ENCODER_A_PORT, ENCODER_A_PIN) == Bit_SET) ? 1 : 0;
  b = (GPIO_ReadInputDataBit(ENCODER_B_PORT, ENCODER_B_PIN) == Bit_SET) ? 1 : 0;
  state = (uint8_t)((a << 1) | b);

  if (state != s_prev_state)
  {
    change = s_enc_table[((uint16_t)s_prev_state << 2) | state];
    s_accum = (int8_t)(s_accum + change);
    s_prev_state = state;

    if (s_accum >= ENCODER_COUNTS_PER_STEP)
    {
      s_accum = (int8_t)(s_accum - ENCODER_COUNTS_PER_STEP);
      if (s_delta < 100)
      {
        s_delta++;
      }
    }
    else if (s_accum <= -ENCODER_COUNTS_PER_STEP)
    {
      s_accum = (int8_t)(s_accum + ENCODER_COUNTS_PER_STEP);
      if (s_delta > -100)
      {
        s_delta--;
      }
    }
  }
}

int8_t Encoder_GetDelta(void)
{
  int8_t d = s_delta;

  s_delta = 0;
  return d;
}
