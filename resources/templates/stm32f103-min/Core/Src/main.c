/**
 * @file    main.c
 * @brief   STM32F103C8T6 (Blue Pill) demo, no HAL and no Keil:
 *            - PC13 on-board LED driven low and left on
 *            - USART1 (PA9/PA10) at 115200 printing "nihao" once a second
 *
 * Clocking note that matters: this project's copy of ST's system_stm32f1xx.c is
 * the CMSIS-only variant.  Its SystemInit() merely points the vector table at
 * flash -- it never programs the PLL or the prescalers.  The core therefore runs
 * at the 8 MHz HSI reset default, and SystemCoreClock's initialiser of 8000000
 * is simply the truth.  Nothing here needs more speed (115200 baud is a 0.64 %
 * fit at 8 MHz), so the PLL is deliberately left alone.
 *
 * Board wiring assumed for the LED (the classic Blue Pill): the LED sits between
 * 3V3 and PC13 through a resistor, so PC13 LOW lights it.  Build with
 * -DPC13_ACTIVE_HIGH=1 if yours is wired to GND instead.
 *
 * Serial wiring is documented in uart.c -- PA9 -> CH340 RXD, PA10 -> CH340 TXD,
 * grounds common.
 */

#include "stm32f1xx.h"
#include "uart.h"

#ifndef PC13_ACTIVE_HIGH
#define PC13_ACTIVE_HIGH 0
#endif

/** Matches the COM port settings used on the PC side (COM9, 115200 8N1). */
#define UART1_BAUD      115200U

/** How often "nihao" goes out.  1000 ms keeps a terminal readable. */
#define TX_PERIOD_MS    1000U

/* ------------------------------------------------------------------ SysTick --
 * A 1 ms tick, used only for delay_ms().  The vector table's SysTick_Handler
 * slot is a weak alias to an infinite loop in ST's startup file, so defining the
 * function here overrides it with no linker script changes.
 */
static volatile uint32_t s_ms_ticks = 0U;

void SysTick_Handler(void)
{
    s_ms_ticks++;
}

static void systick_init_1ms(void)
{
    /* SystemCoreClockUpdate() recomputes SystemCoreClock from the RCC registers
     * rather than trusting the variable, so the tick stays 1 ms even after
     * someone later adds a PLL.  The reload fits in 24 bits by a wide margin
     * (8000 at 8 MHz, 72000 at 72 MHz), so SysTick_Config cannot fail here. */
    SystemCoreClockUpdate();
    (void)SysTick_Config(SystemCoreClock / 1000U);
}

static void delay_ms(uint32_t ms)
{
    /* Unsigned subtraction makes this correct across the tick counter's
     * wraparound, and it is a plain spin so a stalled timer shows up as a hang
     * rather than as a board that mysteriously sleeps forever. */
    uint32_t start = s_ms_ticks;
    while ((s_ms_ticks - start) < ms) {
        /* spin */
    }
}

/* ---------------------------------------------------------------- PC13 LED --
 * PC13 is on GPIOC.  CRH holds 4 bits per pin for pins 8..15, so PC13 is its
 * bits 23:20: CNF=00 (push-pull output), MODE=10 (output, 2 MHz).
 */
static void led_init(void)
{
    RCC->APB2ENR |= RCC_APB2ENR_IOPCEN;
    (void)RCC->APB2ENR;

    GPIOC->CRH = (GPIOC->CRH & ~(0xFUL << 20)) | (0x2UL << 20);
}

static void led_on(void)
{
#if PC13_ACTIVE_HIGH
    GPIOC->BSRR = GPIO_BSRR_BS13;   /* PC13 = 1 */
#else
    GPIOC->BRR  = GPIO_BRR_BR13;    /* PC13 = 0 -> LED on */
#endif
}

/* ------------------------------------------------------------------- main -- */
int main(void)
{
    SystemCoreClockUpdate();    /* make SystemCoreClock match the real clock tree */
    systick_init_1ms();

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
