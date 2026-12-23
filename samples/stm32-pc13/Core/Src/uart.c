/**
 * @file    uart.c
 * @brief   Minimal blocking USART1 driver for the STM32F103C8T6, register level.
 *
 * Wiring on a Blue Pill + CH340 USB-serial adapter:
 *
 *     Blue Pill PA9  (USART1_TX)  ->  CH340 RXD
 *     Blue Pill PA10 (USART1_RX)  ->  CH340 TXD
 *     Blue Pill GND               ->  CH340 GND
 *
 * TX and RX cross over.  A common wiring mistake is connecting TX to TX, which
 * produces silence rather than a readable error.
 */

#include "stm32f1xx.h"   /* pulls in stm32f103xb.h -> system_stm32f1xx.h (SystemCoreClock) */
#include "uart.h"

/**
 * APB2 clock, in Hz.  USART1 hangs off APB2, and its baud generator divides that
 * clock -- *not* the core clock -- so the prescaler has to be taken into account.
 *
 * RM0008 RCC_CFGR PPRE2[2:0]:  0xx = HCLK/1, 100 = /2, 101 = /4, 110 = /8, 111 = /16
 */
uint32_t uart1_pclk2(void)
{
    uint32_t ppre2 = (RCC->CFGR & RCC_CFGR_PPRE2) >> RCC_CFGR_PPRE2_Pos;
    uint32_t div   = (ppre2 < 4U) ? 1U : (1U << (ppre2 - 3U));

    return SystemCoreClock / div;
}

void uart1_init(uint32_t baud)
{
    /* ---- 1. clocks: port A and USART1 both live on APB2 ------------------ */
    RCC->APB2ENR |= RCC_APB2ENR_IOPAEN | RCC_APB2ENR_USART1EN;
    (void)RCC->APB2ENR;                 /* read back: let the clock settle */

    /* ---- 2. pins --------------------------------------------------------
     * CRH holds 4 bits per pin for pins 8..15, so
     *   PA9  -> bits  7:4  = 0b1011 -> CNF=10 (alternate function push-pull)
     *                                  MODE=11 (output, 50 MHz)
     *   PA10 -> bits 11:8  = 0b0100 -> CNF=01 (floating input)
     *                                  MODE=00 (input)
     * PA9 must be an *alternate function* output, not a plain GPIO output: the
     * USART drives the pin through the AF path, and a plain output would just
     * hold whatever ODR says.
     */
    GPIOA->CRH = (GPIOA->CRH & ~((0xFUL << 4) | (0xFUL << 8)))
               |  (0xBUL << 4)          /* PA9  = USART1_TX */
               |  (0x4UL << 8);         /* PA10 = USART1_RX */

    /* ---- 3. baud rate ---------------------------------------------------
     * USARTDIV = PCLK2 / (16 * baud), and BRR stores USARTDIV * 16, so simply
     *        BRR = PCLK2 / baud
     * with +baud/2 providing the round-to-nearest.
     *
     * The arithmetic is done here rather than hard-coding the famous 0x271
     * (which is right for 72 MHz) because this chip is running from the 8 MHz
     * HSI: SystemInit() in ST's system_stm32f1xx.c only sets the vector table
     * and never touches the clock tree, so there is no PLL and PCLK2 is 8 MHz.
     * A hard-coded 0x271 would give 12800 baud and nothing but garbage.
     *
     * At 8 MHz / 115200 this yields BRR = 69 -> 115942 baud, +0.64 % error,
     * comfortably inside the ~2 % a UART receiver tolerates.
     */
    USART1->BRR = (uart1_pclk2() + (baud / 2U)) / baud;

    /* ---- 4. frame format and enable -------------------------------------
     * 8 data bits, no parity, 1 stop bit are the reset defaults of CR1/CR2, so
     * they need no writes.  What does need writing: transmitter, receiver, and
     * the peripheral enable bit, which must come last.
     */
    USART1->CR1 = USART_CR1_TE | USART_CR1_RE | USART_CR1_UE;
}

void uart1_putc(char c)
{
    /* TXE (SR bit 7) means DR has been handed to the shift register and is
     * ready for the next byte.  Waiting on it here is what makes this driver
     * "blocking" -- no interrupts, no DMA, nothing to get out of sync. */
    while ((USART1->SR & USART_SR_TXE) == 0U) {
        /* spin */
    }
    USART1->DR = (uint32_t)(uint8_t)c;
}

void uart1_puts(const char *s)
{
    while (*s != '\0') {
        uart1_putc(*s);
        s++;
    }
}

void uart1_flush(void)
{
    /* TXE says DR is empty; TC (SR bit 6) says the shift register is empty too,
     * i.e. the last stop bit has actually gone out on the wire. */
    while ((USART1->SR & USART_SR_TC) == 0U) {
        /* spin */
    }
}
