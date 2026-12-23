#ifndef __ENCODER_H
#define __ENCODER_H

#include "stm32f10x.h"

/* 5-pin rotary encoder module:
   VCC -> 3.3V, GND -> GND, C (common) -> GND, A -> PB12, B -> PB13.
   No SW pin is exposed on this module. */
#define ENCODER_A_PORT   GPIOB
#define ENCODER_A_PIN    GPIO_Pin_12
#define ENCODER_B_PORT   GPIOB
#define ENCODER_B_PIN    GPIO_Pin_13

/* Number of quadrature edges per mechanical detent.
   Usually 4 for EC11; change to 2 if one click gives two steps. */
#define ENCODER_COUNTS_PER_STEP   4

void Encoder_Init(void);
void Encoder_Scan(void);          /* call every 1 ms */
int8_t Encoder_GetDelta(void);    /* detent steps since last call, returns and clears */

#endif /* __ENCODER_H */
