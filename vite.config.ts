import { defineConfig } from 'vitest/config'

export default defineConfig({
  // 用相對路徑：放在 https://<帳號>.github.io/<任何 repo 名稱>/ 底下都能用，不用另外設定 repo 名稱
  base: './',
  test: {
    include: ['tests/**/*.test.ts'],
    // 預設 5 秒太緊：最慢的測試（投手拿球的手不穿過身體）單獨跑就要 4～5 秒，全部測試檔一起跑時
    // 分到效率核心的會慢 2～3 倍。測試都是同步的算數字，時間上限本來就停不了它，只是用來報「太慢」
    testTimeout: 20_000,
  },
})
