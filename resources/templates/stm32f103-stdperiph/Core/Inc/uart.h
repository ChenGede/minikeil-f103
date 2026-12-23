/**
 * @file    uart.h
 * @brief   Minimal blocking USART1 driver for the STM32F103C8T6 (StdPeriph).
 *
 * USART1 is the one on APB2 and it comes out on PA9 (TX) / PA10 (RX) -- the
 * pins labelled "PA9"/"PA10" (or "A9"/"A10") on a Blue Pill.
 */

#ifndef UART_H
#define UART_H

#include <stdint.h>

/**
 * Configure PA9/PA10 and USART1 for 8 data bits, no parity, 1 stop bit.
 * @param baud  Baud rate, e.g. 115200.  The divisor is computed from the real
 *              APB2 clock at run time, so this stays correct whatever the
 *              clock tree is doing.
 */
void uart1_init(uint32_t baud);

/** Blocking send of one byte. */
void uart1_putc(char c);

/** Blocking send of a NUL-terminated string. */
void uart1_puts(const char *s);

/** Block until the last byte has fully left the shift register. */
void uart1_flush(void);

/** The APB2 clock USART1 is actually running from, in Hz. */
uint32_t uart1_pclk2(void);

#endif /* UART_H */
