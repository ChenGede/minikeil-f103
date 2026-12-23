#include "buzzer.h"
#include "delay.h"

void Buzzer_Init(void)
{
  GPIO_InitTypeDef gpio;

  RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOA, ENABLE);

  gpio.GPIO_Pin = BUZZER_PIN;
  /* Open-drain: low = sink current (beep), high = Hi-Z (module's own pull-up
     turns the PNP off). Required because the buzzer module VCC is 5V. */
  gpio.GPIO_Mode = GPIO_Mode_Out_OD;
  gpio.GPIO_Speed = GPIO_Speed_2MHz;
  GPIO_Init(BUZZER_PORT, &gpio);

  /* Low-level trigger: keep PA8 high to stay silent after power-up. */
  Buzzer_Off();
}

void Buzzer_On(void)
{
  GPIO_ResetBits(BUZZER_PORT, BUZZER_PIN);
}

void Buzzer_Off(void)
{
  GPIO_SetBits(BUZZER_PORT, BUZZER_PIN);
}

void Buzzer_Beep(uint16_t ms)
{
  Buzzer_On();
  Delay_Ms(ms);
  Buzzer_Off();
}

/* Three short beeps for wrong PIN / lockout. */
void Buzzer_Error(void)
{
  Buzzer_Beep(90);
  Delay_Ms(80);
  Buzzer_Beep(90);
  Delay_Ms(80);
  Buzzer_Beep(90);
}
