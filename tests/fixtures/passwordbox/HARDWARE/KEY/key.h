#ifndef __KEY_H
#define __KEY_H

#include "stm32f10x.h"

/* 4x4 matrix keypad, only S1..S3 used: row R1 tied to GND, columns C1..C3
   go to the MCU pins with internal pull-up (active low).
   KEY1 S1 (confirm/enter) : C1 -> PA3
   KEY2 S2 (cancel/back)   : C2 -> PA0
   KEY3 S3 (clear/lock)    : C3 -> PA1 */
#define KEY_EVENT_NONE     0
#define KEY_EVENT_CONFIRM  1
#define KEY_EVENT_CANCEL   2
#define KEY_EVENT_LOCK     3

void Key_Init(void);
uint8_t Key_Scan(void);   /* call every 1 ms, returns one event or KEY_EVENT_NONE */
uint8_t Key_ConfirmDown(void);  /* 1 while S1 (PA3) is held low */

#endif /* __KEY_H */
