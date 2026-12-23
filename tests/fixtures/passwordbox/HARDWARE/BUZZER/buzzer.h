#ifndef __BUZZER_H
#define __BUZZER_H

#include "stm32f10x.h"

/* Active buzzer module, low-level trigger, module VCC on the 5V rail:
   PA8 open-drain: low -> sink current -> beep, high (Hi-Z) -> silent.
   PA8 is 5V tolerant, the module input is pulled up to its VCC. */
#define BUZZER_PORT   GPIOA
#define BUZZER_PIN    GPIO_Pin_8

void Buzzer_Init(void);
void Buzzer_On(void);
void Buzzer_Off(void);
void Buzzer_Beep(uint16_t ms);
void Buzzer_Error(void);

#endif /* __BUZZER_H */
