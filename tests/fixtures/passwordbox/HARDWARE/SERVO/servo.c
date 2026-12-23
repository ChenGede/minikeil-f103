#include "servo.h"
#include "delay.h"

static uint8_t s_angle = 90;
static uint8_t s_released = 1;

static uint16_t Servo_AngleToPulse(uint8_t angle)
{
  /* 0 deg -> 0.5 ms (CCR 500), 180 deg -> 2.5 ms (CCR 2500) at 1 MHz timer */
  return (uint16_t)(500 + ((uint16_t)angle * 2000) / 180);
}

/* PA2 push-pull output: 0-3.3V logic level PWM, works with SG90 directly
   without any external resistor. */
static void Servo_PinPwm(void)
{
  GPIO_InitTypeDef gpio;

  gpio.GPIO_Pin = SERVO_PIN;
  gpio.GPIO_Mode = GPIO_Mode_AF_PP;
  gpio.GPIO_Speed = GPIO_Speed_50MHz;
  GPIO_Init(SERVO_PORT, &gpio);
}

static void Servo_PinLow(void)
{
  GPIO_InitTypeDef gpio;

  GPIO_ResetBits(SERVO_PORT, SERVO_PIN);
  gpio.GPIO_Pin = SERVO_PIN;
  gpio.GPIO_Mode = GPIO_Mode_Out_PP;
  gpio.GPIO_Speed = GPIO_Speed_50MHz;
  GPIO_Init(SERVO_PORT, &gpio);
  GPIO_ResetBits(SERVO_PORT, SERVO_PIN);
}

void Servo_Init(void)
{
  TIM_TimeBaseInitTypeDef tim_base;
  TIM_OCInitTypeDef tim_oc;

  RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOA, ENABLE);
  RCC_APB1PeriphClockCmd(RCC_APB1Periph_TIM2, ENABLE);

  /* Keep PA2 low at power-up: no PWM -> motor is not energized and does not buzz. */
  Servo_PinLow();

  /* 72 MHz / 72 = 1 MHz, period 20000 counts = 20 ms (50 Hz) */
  TIM_TimeBaseStructInit(&tim_base);
  tim_base.TIM_Prescaler = 72 - 1;
  tim_base.TIM_Period = 20000 - 1;
  tim_base.TIM_ClockDivision = TIM_CKD_DIV1;
  tim_base.TIM_CounterMode = TIM_CounterMode_Up;
  TIM_TimeBaseInit(TIM2, &tim_base);

  TIM_OCStructInit(&tim_oc);
  tim_oc.TIM_OCMode = TIM_OCMode_PWM1;
  tim_oc.TIM_OutputState = TIM_OutputState_Enable;
  tim_oc.TIM_Pulse = Servo_AngleToPulse(90);
  tim_oc.TIM_OCPolarity = TIM_OCPolarity_High;
  TIM_OC3Init(TIM2, &tim_oc);

  TIM_OC3PreloadConfig(TIM2, TIM_OCPreload_Enable);
  TIM_ARRPreloadConfig(TIM2, ENABLE);

  /* Do NOT enable TIM2 here. PWM starts only when Servo_SetAngle is called. */
  s_angle = 90;
  s_released = 1;
}

/* Cut the PWM signal: servo stops holding torque and goes silent. */
void Servo_Release(void)
{
  TIM_Cmd(TIM2, DISABLE);
  Servo_PinLow();
  s_released = 1;
}

void Servo_SetAngle(uint8_t angle)
{
  uint16_t pulse;

  if (angle > 180)
  {
    angle = 180;
  }
  s_angle = angle;
  pulse = Servo_AngleToPulse(angle);

  if (s_released)
  {
    TIM_Cmd(TIM2, DISABLE);
    TIM_SetCounter(TIM2, 0);
    TIM_SetCompare3(TIM2, pulse);
    Servo_PinPwm();
    TIM_Cmd(TIM2, ENABLE);
    s_released = 0;
  }
  else
  {
    TIM_SetCompare3(TIM2, pulse);
  }
}

uint8_t Servo_GetAngle(void)
{
  return s_angle;
}

/* Move slowly to reduce the start-up current spike on the 5V rail.
   When the target is reached the PWM is released, so the servo is silent
   while the box sits locked or unlocked. */
void Servo_SweepTo(uint8_t target)
{
  if (target > 180)
  {
    target = 180;
  }

  while (s_angle < target)
  {
    if (target - s_angle >= 2)
    {
      Servo_SetAngle((uint8_t)(s_angle + 2));
    }
    else
    {
      Servo_SetAngle(target);
    }
    Delay_Ms(25);
  }

  while (s_angle > target)
  {
    if (s_angle - target >= 2)
    {
      Servo_SetAngle((uint8_t)(s_angle - 2));
    }
    else
    {
      Servo_SetAngle(target);
    }
    Delay_Ms(25);
  }

  /* Let the servo settle on the final position, then stop driving it. */
  Delay_Ms(80);
  Servo_Release();
}
