#ifndef __SERVO_H
#define __SERVO_H

#include "stm32f10x.h"

/* SG90 servo signal on PA2 (TIM2_CH3), 50 Hz PWM, 3.3V push-pull.
   No extra resistor needed. Brown wire -> GND, red wire -> 5V rail,
   orange/yellow wire -> A2. */
#define SERVO_PORT   GPIOA
#define SERVO_PIN    GPIO_Pin_2

void Servo_Init(void);
void Servo_SetAngle(uint8_t angle);
void Servo_SweepTo(uint8_t target);
void Servo_Release(void);
uint8_t Servo_GetAngle(void);

#endif /* __SERVO_H */
