/**
 * @file    main.c
 * @brief   STM32F103C8T6 (Blue Pill) demo built on the STM32F10x Standard
 *          Peripheral Library V3.5.0:
 *            - PC13 on-board LED driven low and left on
 *            - USART1 (PA9/PA10) at 115200 printing "nihao" once a second
 *
 * SystemInit() in system_stm32f10x.c programs the PLL from the 8 MHz HSE
 * crystal and raises the core clock to 72 MHz before main() is entered.
 * SysTick is then configured for a 1 ms tick from SystemCoreClock, so the
 * delay stays correct if you change the clock tree.
 *
 * Board wiring assumed for the LED (the classic Blue Pill): the LED sits between
 * 3V3 and PC13 through a resistor, so PC13 LOW lights it.  Define
 * PC13_ACTIVE_HIGH=1 in the project options if yours is wired to GND instead.
 *
 * Serial wiring is documented in uart.c -- PA9 -> CH340 RXD, PA10 -> CH340 TXD,
 * grounds common.
 */

#include "stm32f10x.h"
#include "uart.h"

#ifndef PC13_ACTIVE_HIGH
#define PC13_ACTIVE_HIGH 0
#endif

/** Matches the COM port settings used on the PC side (115200 8N1). */
#define UART1_BAUD      115200U

/** How often "nihao" goes out.  1000 ms keeps a terminal readable. */
#define TX_PERIOD_MS    1000U

/* 1 ms tick counter, incremented by SysTick_Handler in stm32f10x_it.c. */
extern volatile uint32_t g_ms_ticks;

static void delay_ms(uint32_t ms)
{
    /* Unsigned subtraction stays correct across the counter's wraparound. */
    uint32_t start = g_ms_ticks;
    while ((g_ms_ticks - start) < ms) {
        /* spin */
    }
}

static void led_init(void)
{
    GPIO_InitTypeDef gpio;

    RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOC, ENABLE);

    gpio.GPIO_Pin   = GPIO_Pin_13;
    gpio.GPIO_Speed = GPIO_Speed_2MHz;
    gpio.GPIO_Mode  = GPIO_Mode_Out_PP;
    GPIO_Init(GPIOC, &gpio);
}

static void led_on(void)
{
#if PC13_ACTIVE_HIGH
    GPIO_SetBits(GPIOC, GPIO_Pin_13);     /* PC13 = 1 */
#else
    GPIO_ResetBits(GPIOC, GPIO_Pin_13);   /* PC13 = 0 -> LED on */
#endif
}

int main(void)
{
    /* Make SystemCoreClock match the real clock tree before using it. */
    SystemCoreClockUpdate();

    /* 1 ms SysTick; the handler is defined in stm32f10x_it.c. */
    if (SysTick_Config(SystemCoreClock / 1000U) != 0U) {
        for (;;) {
            /* cannot happen at 72 MHz (reload = 72000 < 2^24) */
        }
    }

    led_init();
    led_on();                   /* set once; nothing clears it, so it stays lit */

    uart1_init(UART1_BAUD);

    for (;;) {
        /* "nihao" is 5 characters; \r\n makes a Windows terminal start each
         * line at column 0 instead of stair-stepping. */
        uart1_puts("nihao\r\n");
        delay_ms(TX_PERIOD_MS);
    }
}
