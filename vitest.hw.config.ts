import { defineConfig } from 'vitest/config'

// Hardware-in-the-loop tests: require a real ST-Link/J-Link and an STM32F103 board.
export default defineConfig({
  test: {
    include: ['tests/hw/**/*.test.ts'],
    environment: 'node',
    testTimeout: 120000,
    hookTimeout: 60000,
    fileParallelism: false
  }
})
