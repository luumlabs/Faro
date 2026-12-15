// Each file has its own process. The Linux server checks its sandbox before starting the app.
if (process.env.NODE_TEST_CONTEXT === 'child-v8') {
  const { linuxSandbox } = await import('../../src/tools/bubblewrap.ts')
  if (!await linuxSandbox.check() && process.env.FARO_REQUIRE_LIVE_SANDBOX === '1') {
    throw new Error('The installed Linux sandbox failed its startup probe: ' + linuxSandbox.diagnostic())
  }
}
