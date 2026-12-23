/**
 * @file    uart.c
 * @brief   Minimal blocking USART1 driver for the STM32F103C8T6, built on the
 *          STM32F10x Standard Peripheral Library (V3.5.0).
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

#include "stm32f10x.h"
#include "uart.h"

uint32_t uart1_pclk2(void)
{
    RCC_ClocksTypeDef clocks;

    RCC_GetClocksFreq(&clocks);
    return clocks.PCLK2_Frequency;
}

void uart1_init(uint32_t baud)
{
    GPIO_InitTypeDef  gpio;
    USART_InitTypeDef usart;

    /* USART1 and GPIOA both live on APB2. */
    RCC_APB2PeriphClockCmd(RCC_APB2Periph_USART1 | RCC_APB2Periph_GPIOA, ENABLE);

    /* PA9 = USART1_TX, alternate-function push-pull output. */
    gpio.GPIO_Pin   = GPIO_Pin_9;
    gpio.GPIO_Speed = GPIO_Speed_50MHz;
    gpio.GPIO_Mode  = GPIO_Mode_AF_PP;
    GPIO_Init(GPIOA, &gpio);

    /* PA10 = USART1_RX, floating input. */
    gpio.GPIO_Pin   = GPIO_Pin_10;
    gpio.GPIO_Mode  = GPIO_Mode_IN_FLOATING;
    GPIO_Init(GPIOA, &gpio);

    /* 115200 8N1, no hardware flow control, TX + RX enabled. */
    USART_StructInit(&usart);
    usart.USART_BaudRate            = baud;
    usart.USART_WordLength          = USART_WordLength_8b;
    usart.USART_StopBits            = USART_StopBits_1;
    usart.USART_Parity              = USART_Parity_No;
    usart.USART_HardwareFlowControl = USART_HardwareFlowControl_None;
    usart.USART_Mode                = USART_Mode_Rx | USART_Mode_Tx;
    USART_Init(USART1, &usart);

    USART_Cmd(USART1, ENABLE);
}

void uart1_putc(char c)
{
    /* Wait until the transmit data register is empty, then hand over the byte. */
    while (USART_GetFlagStatus(USART1, USART_FLAG_TXE) == RESET) {
        /* spin */
    }
    USART_SendData(USART1, (uint8_t)c);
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
    /* TC: the last byte has fully left the shift register. */
    while (USART_GetFlagStatus(USART1, USART_FLAG_TC) == RESET) {
        /* spin */
    }
}
