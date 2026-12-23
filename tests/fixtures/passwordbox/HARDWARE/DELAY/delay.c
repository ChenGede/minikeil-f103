#include "delay.h"

/* Millisecond counter incremented by SysTick_Handler (stm32f10x_it.c). */
static volatile uint32_t s_tick_ms = 0;

void Delay_Init(void)
{
  s_tick_ms = 0;
  /* 1 ms tick, 72 MHz / 72 000 = 1000 Hz */
  SysTick_Config(SystemCoreClock / 1000);
}

void Delay_Tick(void)
{
  s_tick_ms++;
}

uint32_t Delay_GetTick(void)
{
  return s_tick_ms;
}

/* Blocking millisecond delay based on the SysTick counter. */
void Delay_Ms(uint32_t ms)
{
  uint32_t start = s_tick_ms;

  while ((uint32_t)(s_tick_ms - start) < ms)
  {
  }
}

/* Coarse microsecond delay, used only by the software I2C bit-bang.
   Roughly 1 us per loop at 72 MHz (a little conservative, I2C is ~200 kHz). */
void Delay_Us(uint32_t us)
{
  volatile uint32_t n;

  while (us--)
  {
    n = 8;
    while (n--)
    {
      __NOP(); __NOP(); __NOP(); __NOP();
      __NOP(); __NOP(); __NOP(); __NOP();
    }
  }
}
